import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createDecipheriv,
  createSign,
  createVerify,
  randomBytes,
  randomInt,
} from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PaymentStatus, Prisma, TaskStatus } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { CreateOrderDto } from "./dto/create-order.dto";

const HD_UNLOCK_PRODUCT_CODE = "pack_hd_9_9";
const DEFAULT_HD_UNLOCK_TITLE = "高清解锁";
const DEFAULT_HD_UNLOCK_CREDITS = 1;
const DEFAULT_HD_UNLOCK_AMOUNT_FEN = 990;

const BASE_PRODUCT_PACKS = [
  { code: "pack_20", title: "20次修复", credits: 20, amountFen: 2990 },
  { code: "pack_50", title: "50次修复", credits: 50, amountFen: 5990 },
  { code: "pack_100", title: "100次修复", credits: 100, amountFen: 9990 },
] as const;
const WECHAT_NOTIFY_TIMESTAMP_TOLERANCE_SEC = 300;
const WECHAT_NOTIFY_REPLAY_CACHE_TTL_SEC =
  WECHAT_NOTIFY_TIMESTAMP_TOLERANCE_SEC * 2;

type RequestHeaders = Record<string, string | string[] | undefined>;

type WechatPayConfig = {
  appId: string;
  mchId: string;
  mchSerialNo: string;
  mchPrivateKeyPem: string;
  notifyUrl: string;
  apiV3Key?: string;
  platformCertPem?: string;
  platformSerialNo?: string;
  publicKeyPem?: string;
  publicKeyId?: string;
  notifyStrictVerify: boolean;
  baseUrl: string;
};

type WechatNotifyPayload = {
  id?: string;
  event_type?: string;
  resource?: {
    algorithm?: string;
    ciphertext?: string;
    associated_data?: string;
    nonce?: string;
  };
  out_trade_no?: string;
  outTradeNo?: string;
  transaction_id?: string;
  transactionId?: string;
};

type WechatNotifyAmount = {
  total?: number;
  currency?: string;
  payer_total?: number;
  payer_currency?: string;
};

type WechatNotifyTransaction = {
  out_trade_no?: string;
  transaction_id?: string;
  trade_state?: string;
  appid?: string;
  mchid?: string;
  amount?: WechatNotifyAmount;
  [key: string]: unknown;
};

type WechatOrderQueryResult = {
  out_trade_no?: string;
  transaction_id?: string;
  trade_state?: string;
};

type PaymentOrderNotifyCheck = {
  id: string;
  outTradeNo: string;
  amountFen: number;
  currency: string;
  status: PaymentStatus;
  transactionId: string | null;
};

type ProductPack = {
  code: string;
  title: string;
  credits: number;
  amountFen: number;
};

@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);
  private readonly notifyReplayCache = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.assertDevPaySafeOnBoot();
  }

  listProducts(): Array<{
    code: string;
    title: string;
    credits: number;
    amountFen: number;
  }> {
    return this.getProductPacks();
  }

  getCapabilities(): {
    createOrderTaskId: true;
    unlockOrderId: true;
    confirmOrderEndpoint: true;
  } {
    return {
      createOrderTaskId: true,
      unlockOrderId: true,
      confirmOrderEndpoint: true,
    };
  }

  async createOrder(
    userId: string,
    dto: CreateOrderDto,
  ): Promise<{
    orderId: string;
    outTradeNo: string;
    amountFen: number;
    credits: number;
    mockPayment: boolean;
    payParams: Record<string, string>;
  }> {
    const startedAt = Date.now();
    const product = this.getProductPacks().find(
      (item) => item.code === dto.productCode,
    );
    if (!product) {
      throw new BadRequestException("Unsupported productCode.");
    }

    const enableDevPay = this.readBooleanEnv("ENABLE_DEV_PAY", false);
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, openid: true },
    });

    if (!user) {
      throw new NotFoundException("User not found, please re-login.");
    }
    if (enableDevPay) {
      this.assertMockPaidAccess(userId);
    }
    if (!enableDevPay && (!user.openid || this.isPseudoOpenid(user.openid))) {
      throw new BadRequestException("Account is not bound to WeChat. Please login again.");
    }

    await this.assertOrderTaskEligible(userId, product.code, dto.taskId);

    const outTradeNo = `${Date.now()}${randomInt(100000, 999999)}`;
    const order = await this.prisma.paymentOrder.create({
      data: {
        userId,
        outTradeNo,
        amountFen: product.amountFen,
        credits: product.credits,
        productCode: product.code,
        status: PaymentStatus.pending,
      },
    });

    if (enableDevPay) {
      this.logger.log(
        `payment.create_order total_ms=${Date.now() - startedAt} userId=${userId} productCode=${product.code} mode=dev_pay`,
      );
      return {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        amountFen: order.amountFen,
        credits: order.credits,
        mockPayment: true,
        payParams: {
          nonceStr: "mock-nonce",
          timeStamp: String(Math.floor(Date.now() / 1000)),
          package: `prepay_id=mock_${order.outTradeNo}`,
          signType: "RSA",
          paySign: "mock-signature",
        },
      };
    }

    const openid = String(user.openid);
    const payConfig = this.getWechatPayConfigOrThrow();
    try {
      const prepayStartedAt = Date.now();
      const prepayId = await this.createWechatPrepayOrder({
        appId: payConfig.appId,
        mchId: payConfig.mchId,
        notifyUrl: payConfig.notifyUrl,
        outTradeNo: order.outTradeNo,
        amountFen: order.amountFen,
        productTitle: product.title,
        openid,
      });
      this.logger.log(
        `payment.create_order wechat_prepay_ms=${Date.now() - prepayStartedAt} userId=${userId} productCode=${product.code}`,
      );

      this.logger.log(
        `payment.create_order total_ms=${Date.now() - startedAt} userId=${userId} productCode=${product.code} mode=wechat_pay`,
      );
      return {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        amountFen: order.amountFen,
        credits: order.credits,
        mockPayment: false,
        payParams: this.buildMiniProgramPayParams(
          payConfig.appId,
          prepayId,
          payConfig.mchPrivateKeyPem,
        ),
      };
    } catch (error) {
      await this.safeMarkOrderFailed(order.id);
      this.logger.warn(
        `payment.create_order failed_ms=${Date.now() - startedAt} userId=${userId} productCode=${product.code} error=${this.getErrorMessage(error)}`,
      );
      throw new BadRequestException(
        `创建微信支付订单失败: ${this.getErrorMessage(error)}`,
      );
    }
  }

  async handleWechatNotify(
    payload: WechatNotifyPayload,
    headers: RequestHeaders = {},
    rawBody = "",
  ): Promise<{ code: "SUCCESS"; message: string }> {
    if (!payload.resource?.ciphertext) {
      throw new BadRequestException(
        "Invalid notify payload: encrypted resource is required.",
      );
    }

    const payConfig = this.getWechatPayConfigOrThrow();
    this.verifyWechatNotifySignature(payConfig, headers, rawBody);
    const transaction = this.decryptWechatNotifyResource(
      payConfig,
      payload.resource,
    );
    const outTradeNo = String(transaction.out_trade_no ?? "").trim();
    const transactionId = String(transaction.transaction_id ?? "").trim();
    const tradeState = String(transaction.trade_state ?? "")
      .trim()
      .toUpperCase();
    if (!outTradeNo) {
      throw new BadRequestException("Missing out_trade_no in notify payload.");
    }

    const order = await this.prisma.paymentOrder.findUnique({
      where: { outTradeNo },
      select: {
        id: true,
        outTradeNo: true,
        amountFen: true,
        currency: true,
        status: true,
        transactionId: true,
      },
    });
    if (!order) {
      throw new NotFoundException("Order not found for outTradeNo.");
    }

    this.assertNotifyOrderConsistency(payConfig, order, transaction);

    const notifyId = String(payload.id ?? "").trim();
    if (notifyId) {
      const duplicated = await this.hasDuplicateNotifyId(order.id, notifyId);
      if (duplicated) {
        this.logger.warn(
          `Duplicate wechat notify ignored. outTradeNo=${outTradeNo} notifyId=${notifyId}`,
        );
        return { code: "SUCCESS", message: "成功" };
      }
    }

    if (tradeState === "SUCCESS") {
      await this.markOrderPaid(outTradeNo, transactionId, {
        payload,
        transaction,
        source: "wechat_notify",
      });
      return { code: "SUCCESS", message: "成功" };
    }

    await this.recordPaymentCallback(outTradeNo, {
      payload,
      transaction,
      source: "wechat_notify_non_success",
    });
    if (
      tradeState === "CLOSED" ||
      tradeState === "REVOKED" ||
      tradeState === "PAYERROR"
    ) {
      await this.safeMarkOrderFailedByOutTradeNo(outTradeNo);
    }
    return { code: "SUCCESS", message: "成功" };
  }

  async confirmOrder(
    userId: string,
    orderId: string,
  ): Promise<{
    orderId: string;
    outTradeNo: string;
    paid: boolean;
    state: string;
  }> {
    const startedAt = Date.now();
    const order = await this.prisma.paymentOrder.findFirst({
      where: { id: orderId, userId },
    });
    if (!order) {
      throw new NotFoundException("Order not found.");
    }

    if (order.status === PaymentStatus.paid) {
      this.logger.log(
        `payment.confirm_order total_ms=${Date.now() - startedAt} userId=${userId} orderId=${orderId} mode=local_paid`,
      );
      return {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        paid: true,
        state: "SUCCESS",
      };
    }

    if (this.readBooleanEnv("ENABLE_DEV_PAY", false)) {
      this.logger.log(
        `payment.confirm_order total_ms=${Date.now() - startedAt} userId=${userId} orderId=${orderId} mode=dev_pay_pending`,
      );
      return {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        paid: false,
        state: "PENDING",
      };
    }

    const queryStartedAt = Date.now();
    const query = await this.queryWechatOrderByOutTradeNo(order.outTradeNo);
    this.logger.log(
      `payment.confirm_order wechat_query_ms=${Date.now() - queryStartedAt} userId=${userId} orderId=${orderId}`,
    );
    const state = String(query.trade_state ?? "UNKNOWN");
    if (state === "SUCCESS") {
      await this.markOrderPaid(
        order.outTradeNo,
        String(query.transaction_id ?? ""),
        { source: "active_confirm", query },
      );
      this.logger.log(
        `payment.confirm_order total_ms=${Date.now() - startedAt} userId=${userId} orderId=${orderId} state=${state}`,
      );
      return {
        orderId: order.id,
        outTradeNo: order.outTradeNo,
        paid: true,
        state,
      };
    }

    if (state === "CLOSED" || state === "REVOKED" || state === "PAYERROR") {
      await this.safeMarkOrderFailed(order.id);
    }

    this.logger.log(
      `payment.confirm_order total_ms=${Date.now() - startedAt} userId=${userId} orderId=${orderId} state=${state}`,
    );
    return {
      orderId: order.id,
      outTradeNo: order.outTradeNo,
      paid: false,
      state,
    };
  }

  async mockPay(userId: string, orderId: string): Promise<{
    success: boolean;
    alreadyPaid: boolean;
    outTradeNo: string;
  }> {
    const enableDevPay = this.readBooleanEnv("ENABLE_DEV_PAY", false);
    if (!enableDevPay) {
      throw new ForbiddenException("ENABLE_DEV_PAY is false.");
    }
    this.assertMockPaidAccess(userId);

    const order = await this.prisma.paymentOrder.findFirst({
      where: { id: orderId, userId },
    });
    if (!order) {
      throw new NotFoundException("Order not found.");
    }

    return this.markOrderPaid(order.outTradeNo, `mock_tx_${Date.now()}`, {
      source: "mock_paid",
    });
  }

  private async createWechatPrepayOrder(params: {
    appId: string;
    mchId: string;
    notifyUrl: string;
    outTradeNo: string;
    amountFen: number;
    productTitle: string;
    openid: string;
  }): Promise<string> {
    const payload = await this.requestWechatPay<{
      prepay_id?: string;
    }>("POST", "/v3/pay/transactions/jsapi", {
      appid: params.appId,
      mchid: params.mchId,
      description: params.productTitle,
      out_trade_no: params.outTradeNo,
      notify_url: params.notifyUrl,
      amount: {
        total: params.amountFen,
        currency: "CNY",
      },
      payer: {
        openid: params.openid,
      },
      attach: "old-photo-repair",
    });

    if (!payload?.prepay_id) {
      throw new Error("prepay_id missing in WeChat response");
    }

    return payload.prepay_id;
  }

  private async queryWechatOrderByOutTradeNo(
    outTradeNo: string,
  ): Promise<WechatOrderQueryResult> {
    const payConfig = this.getWechatPayConfigOrThrow();
    const path = `/v3/pay/transactions/out-trade-no/${encodeURIComponent(
      outTradeNo,
    )}?mchid=${encodeURIComponent(payConfig.mchId)}`;
    return this.requestWechatPay<WechatOrderQueryResult>("GET", path, undefined);
  }

  private async requestWechatPay<T>(
    method: "GET" | "POST",
    canonicalPath: string,
    body: Record<string, unknown> | undefined,
  ): Promise<T> {
    const payConfig = this.getWechatPayConfigOrThrow();
    const bodyText = body ? JSON.stringify(body) : "";
    const authorization = this.buildWechatAuthorization(
      method,
      canonicalPath,
      bodyText,
      payConfig,
    );
    const response = await fetch(`${payConfig.baseUrl}${canonicalPath}`, {
      method,
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: authorization,
      },
      body: method === "POST" ? bodyText : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    const rawText = await response.text();
    if (!response.ok) {
      throw new Error(`status=${response.status}, body=${rawText.slice(0, 800)}`);
    }

    if (!rawText) {
      return {} as T;
    }

    return JSON.parse(rawText) as T;
  }

  private buildWechatAuthorization(
    method: "GET" | "POST",
    canonicalPath: string,
    bodyText: string,
    config: WechatPayConfig,
  ): string {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = randomBytes(16).toString("hex");
    const signMessage = `${method}\n${canonicalPath}\n${timestamp}\n${nonceStr}\n${bodyText}\n`;
    const signature = this.signWithMerchantKey(
      signMessage,
      config.mchPrivateKeyPem,
    );

    return (
      'WECHATPAY2-SHA256-RSA2048 ' +
      `mchid="${config.mchId}",` +
      `nonce_str="${nonceStr}",` +
      `timestamp="${timestamp}",` +
      `serial_no="${config.mchSerialNo}",` +
      `signature="${signature}"`
    );
  }

  private buildMiniProgramPayParams(
    appId: string,
    prepayId: string,
    mchPrivateKeyPem: string,
  ): Record<string, string> {
    const timeStamp = String(Math.floor(Date.now() / 1000));
    const nonceStr = randomBytes(16).toString("hex");
    const pkg = `prepay_id=${prepayId}`;
    const signType = "RSA";
    const signMessage = `${appId}\n${timeStamp}\n${nonceStr}\n${pkg}\n`;
    const paySign = this.signWithMerchantKey(signMessage, mchPrivateKeyPem);

    return {
      timeStamp,
      nonceStr,
      package: pkg,
      signType,
      paySign,
    };
  }

  private signWithMerchantKey(message: string, privateKeyPem: string): string {
    const signer = createSign("RSA-SHA256");
    signer.update(message);
    signer.end();
    return signer.sign(privateKeyPem, "base64");
  }

  private verifyWechatNotifySignature(
    config: WechatPayConfig,
    headers: RequestHeaders,
    rawBody: string,
  ): void {
    const serial = this.readHeader(headers, "wechatpay-serial");
    const signature = this.readHeader(headers, "wechatpay-signature");
    const timestamp = this.readHeader(headers, "wechatpay-timestamp");
    const nonce = this.readHeader(headers, "wechatpay-nonce");
    if (!serial || !signature || !timestamp || !nonce) {
      throw new BadRequestException("Wechat notify headers are incomplete.");
    }

    if (signature.startsWith("WECHATPAY/SIGNTEST/")) {
      throw new BadRequestException("Wechat notify sign test traffic detected.");
    }

    const parsedTimestamp = Number(timestamp);
    if (!Number.isInteger(parsedTimestamp) || parsedTimestamp <= 0) {
      throw new BadRequestException("Invalid wechat notify timestamp.");
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (Math.abs(nowSec - parsedTimestamp) > WECHAT_NOTIFY_TIMESTAMP_TOLERANCE_SEC) {
      throw new BadRequestException(
        "Wechat notify timestamp is outside the allowed window.",
      );
    }

    const verifyKeyPem = this.resolveWechatNotifyVerifyKey(config, serial);
    if (!verifyKeyPem) {
      if (config.notifyStrictVerify) {
        throw new BadRequestException(
          "Missing notify verify key. Configure platform certificate or WeChat Pay public key.",
        );
      }
      this.logger.warn("Skip wechat notify signature verify because verify key is empty.");
      return;
    }

    const message = `${timestamp}\n${nonce}\n${rawBody}\n`;
    const verifier = createVerify("RSA-SHA256");
    verifier.update(message);
    verifier.end();
    const valid = verifier.verify(verifyKeyPem, signature, "base64");
    if (!valid) {
      throw new BadRequestException("Invalid wechat notify signature.");
    }

    this.assertNotifyNotReplay(parsedTimestamp, nonce, signature);
  }

  private resolveWechatNotifyVerifyKey(
    config: WechatPayConfig,
    serial: string,
  ): string | undefined {
    const isPublicKeySerial = serial.startsWith("PUB_KEY_ID_");
    if (isPublicKeySerial) {
      if (config.publicKeyId && serial !== config.publicKeyId) {
        throw new BadRequestException("Wechat notify public key id mismatch.");
      }
      return config.publicKeyPem;
    }

    if (config.platformSerialNo && serial !== config.platformSerialNo) {
      throw new BadRequestException("Wechat notify platform serial mismatch.");
    }
    return config.platformCertPem;
  }

  private decryptWechatNotifyResource(
    config: WechatPayConfig,
    resource: NonNullable<WechatNotifyPayload["resource"]>,
  ): WechatNotifyTransaction {
    if (!config.apiV3Key) {
      throw new BadRequestException("WECHAT_PAY_API_V3_KEY is required.");
    }
    if (config.apiV3Key.length !== 32) {
      throw new BadRequestException("WECHAT_PAY_API_V3_KEY must be 32 chars.");
    }
    if (!resource.ciphertext || !resource.nonce) {
      throw new BadRequestException("Invalid notify resource.");
    }

    const ciphertext = Buffer.from(resource.ciphertext, "base64");
    if (ciphertext.length <= 16) {
      throw new BadRequestException("Invalid notify ciphertext.");
    }
    const data = ciphertext.subarray(0, ciphertext.length - 16);
    const authTag = ciphertext.subarray(ciphertext.length - 16);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      Buffer.from(config.apiV3Key, "utf8"),
      Buffer.from(resource.nonce, "utf8"),
    );
    const aad = Buffer.from(resource.associated_data ?? "", "utf8");
    if (aad.length > 0) {
      decipher.setAAD(aad);
    }
    decipher.setAuthTag(authTag);

    const plainText = Buffer.concat([decipher.update(data), decipher.final()])
      .toString("utf8")
      .trim();
    return JSON.parse(plainText) as WechatNotifyTransaction;
  }

  private async markOrderPaid(
    outTradeNo: string,
    transactionId: string,
    callbackPayload?: unknown,
  ): Promise<{ success: boolean; alreadyPaid: boolean; outTradeNo: string }> {
    return this.prisma.$transaction(async (tx) => {
      const order = await tx.paymentOrder.findUnique({ where: { outTradeNo } });
      if (!order) {
        throw new NotFoundException("Order not found for outTradeNo.");
      }

      if (callbackPayload !== undefined) {
        await tx.paymentCallback.create({
          data: {
            orderId: order.id,
            rawPayload: this.toInputJsonValue(callbackPayload),
          },
        });
      }

      // Ensure only one transaction can flip order state to paid.
      const updated = await tx.paymentOrder.updateMany({
        where: {
          id: order.id,
          status: {
            not: PaymentStatus.paid,
          },
        },
        data: {
          status: PaymentStatus.paid,
          transactionId: transactionId || order.transactionId,
          paidAt: new Date(),
        },
      });

      if (updated.count < 1) {
        return {
          success: true,
          alreadyPaid: true,
          outTradeNo,
        };
      }

      const credited = await tx.creditLedger.findFirst({
        where: {
          refType: "payment_order",
          refId: order.id,
        },
      });
      if (!credited) {
        await tx.creditLedger.create({
          data: {
            userId: order.userId,
            delta: order.credits,
            reason: "order_paid",
            refType: "payment_order",
            refId: order.id,
          },
        });
      }

      return {
        success: true,
        alreadyPaid: false,
        outTradeNo,
      };
    });
  }

  private async recordPaymentCallback(
    outTradeNo: string,
    payload: unknown,
  ): Promise<void> {
    const order = await this.prisma.paymentOrder.findUnique({
      where: { outTradeNo },
      select: { id: true },
    });
    if (!order) {
      this.logger.warn(`notify callback ignored: order not found ${outTradeNo}`);
      return;
    }
    await this.prisma.paymentCallback.create({
      data: {
        orderId: order.id,
        rawPayload: this.toInputJsonValue(payload),
      },
    });
  }

  private assertNotifyOrderConsistency(
    config: WechatPayConfig,
    order: PaymentOrderNotifyCheck,
    transaction: WechatNotifyTransaction,
  ): void {
    const txOutTradeNo = String(transaction.out_trade_no ?? "").trim();
    if (txOutTradeNo && txOutTradeNo !== order.outTradeNo) {
      throw new BadRequestException("Wechat notify out_trade_no mismatch.");
    }

    const txMchId = String(transaction.mchid ?? "").trim();
    if (txMchId && txMchId !== config.mchId) {
      throw new BadRequestException("Wechat notify mchid mismatch.");
    }

    const txAppId = String(transaction.appid ?? "").trim();
    if (txAppId && txAppId !== config.appId) {
      throw new BadRequestException("Wechat notify appid mismatch.");
    }

    const tradeState = String(transaction.trade_state ?? "")
      .trim()
      .toUpperCase();
    const txTotal = transaction.amount?.total;
    if (txTotal !== undefined) {
      const normalizedTotal = Number(txTotal);
      if (!Number.isFinite(normalizedTotal)) {
        throw new BadRequestException("Invalid amount.total in notify payload.");
      }
      if (Math.floor(normalizedTotal) !== order.amountFen) {
        throw new BadRequestException("Wechat notify amount mismatch.");
      }
    } else if (tradeState === "SUCCESS") {
      throw new BadRequestException("Missing amount.total in notify payload.");
    }

    const txCurrency = String(transaction.amount?.currency ?? "")
      .trim()
      .toUpperCase();
    const orderCurrency = String(order.currency || "")
      .trim()
      .toUpperCase();
    if (txCurrency && orderCurrency && txCurrency !== orderCurrency) {
      throw new BadRequestException("Wechat notify currency mismatch.");
    }

    const txTransactionId = String(transaction.transaction_id ?? "").trim();
    if (
      order.status === PaymentStatus.paid &&
      order.transactionId &&
      txTransactionId &&
      order.transactionId !== txTransactionId
    ) {
      throw new BadRequestException("Wechat notify transaction_id mismatch.");
    }
  }

  private async hasDuplicateNotifyId(
    orderId: string,
    notifyId: string,
  ): Promise<boolean> {
    const callbacks = await this.prisma.paymentCallback.findMany({
      where: { orderId },
      select: { rawPayload: true },
      orderBy: { receivedAt: "desc" },
      take: 20,
    });

    return callbacks.some(
      (item) => this.extractNotifyId(item.rawPayload) === notifyId,
    );
  }

  private extractNotifyId(rawPayload: Prisma.JsonValue): string {
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      return "";
    }

    const root = rawPayload as Record<string, unknown>;
    const directId = this.normalizeText(root.id);
    if (directId) {
      return directId;
    }

    const payload = root.payload;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return "";
    }

    return this.normalizeText((payload as Record<string, unknown>).id);
  }

  private assertNotifyNotReplay(
    timestamp: number,
    nonce: string,
    signature: string,
  ): void {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [key, seenAt] of this.notifyReplayCache.entries()) {
      if (nowSec - seenAt > WECHAT_NOTIFY_REPLAY_CACHE_TTL_SEC) {
        this.notifyReplayCache.delete(key);
      }
    }

    const replayKey = `${timestamp}:${nonce}:${signature}`;
    if (this.notifyReplayCache.has(replayKey)) {
      throw new BadRequestException("Replay wechat notify detected.");
    }
    this.notifyReplayCache.set(replayKey, nowSec);
  }

  private async safeMarkOrderFailed(orderId: string): Promise<void> {
    try {
      await this.prisma.paymentOrder.update({
        where: { id: orderId },
        data: { status: PaymentStatus.failed },
      });
    } catch (error) {
      this.logger.warn(
        `mark order failed skipped for order=${orderId}: ${this.getErrorMessage(error)}`,
      );
    }
  }

  private async safeMarkOrderFailedByOutTradeNo(outTradeNo: string): Promise<void> {
    try {
      await this.prisma.paymentOrder.update({
        where: { outTradeNo },
        data: { status: PaymentStatus.failed },
      });
    } catch (error) {
      this.logger.warn(
        `mark order failed skipped for outTradeNo=${outTradeNo}: ${this.getErrorMessage(
          error,
        )}`,
      );
    }
  }

  private getWechatPayConfigOrThrow(): WechatPayConfig {
    const appId =
      this.readConfig("WECHAT_PAY_APP_ID") ??
      this.readConfig("WECHATPAY_APPID") ??
      "";
    const mchId =
      this.readConfig("WECHAT_PAY_MCH_ID") ??
      this.readConfig("WECHATPAY_MCH_ID") ??
      "";
    const mchSerialNo =
      this.readConfig("WECHAT_PAY_MCH_SERIAL_NO") ??
      this.readConfig("WECHATPAY_MCH_CERT_SERIAL_NO") ??
      "";
    const notifyUrl =
      this.readConfig("WECHAT_PAY_NOTIFY_URL") ??
      this.readConfig("WECHATPAY_NOTIFY_URL") ??
      "";
    const mchPrivateKeyPem = this.readMerchantPrivateKeyPem();
    const apiV3Key =
      this.readConfig("WECHAT_PAY_API_V3_KEY") ??
      this.readConfig("WECHATPAY_API_V3_KEY");
    const platformCertPem = this.readPlatformCertPem();
    const platformSerialNo =
      this.readConfig("WECHAT_PAY_PLATFORM_SERIAL_NO") ??
      this.readConfig("WECHATPAY_PLATFORM_CERT_SERIAL_NO");
    const publicKeyPem = this.readWechatPayPublicKeyPem();
    const publicKeyId =
      this.readConfig("WECHAT_PAY_PUBLIC_KEY_ID") ??
      this.readConfig("WECHATPAY_PUBLIC_KEY_ID");
    const baseUrl = this.readConfig("WECHAT_PAY_BASE_URL") ?? "https://api.mch.weixin.qq.com";
    const notifyStrictVerify = this.readBooleanEnv(
      "WECHAT_PAY_NOTIFY_STRICT_VERIFY",
      true,
    );

    if (!appId || !mchId || !mchSerialNo || !notifyUrl || !mchPrivateKeyPem) {
      throw new BadRequestException(
        "Missing WeChat Pay config. Required: WECHAT_PAY_APP_ID, WECHAT_PAY_MCH_ID, WECHAT_PAY_MCH_SERIAL_NO, WECHAT_PAY_PRIVATE_KEY_PEM(or PATH), WECHAT_PAY_NOTIFY_URL.",
      );
    }

    return {
      appId,
      mchId,
      mchSerialNo,
      mchPrivateKeyPem,
      notifyUrl,
      apiV3Key,
      platformCertPem,
      platformSerialNo,
      publicKeyPem,
      publicKeyId,
      notifyStrictVerify,
      baseUrl,
    };
  }

  private readMerchantPrivateKeyPem(): string {
    const direct =
      this.readConfig("WECHAT_PAY_PRIVATE_KEY_PEM") ??
      this.readConfig("WECHATPAY_MCH_PRIVATE_KEY");
    if (direct) {
      return this.normalizePemOrPath(direct);
    }

    const path =
      this.readConfig("WECHAT_PAY_PRIVATE_KEY_PATH") ??
      this.readConfig("WECHATPAY_MCH_PRIVATE_KEY_PATH");
    if (!path) {
      return "";
    }
    return this.readPemFromFile(path);
  }

  private readPlatformCertPem(): string | undefined {
    const direct =
      this.readConfig("WECHAT_PAY_PLATFORM_CERT_PEM") ??
      this.readConfig("WECHATPAY_PLATFORM_CERT_PEM");
    if (direct) {
      return this.normalizePemOrPath(direct);
    }

    const path =
      this.readConfig("WECHAT_PAY_PLATFORM_CERT_PATH") ??
      this.readConfig("WECHATPAY_PLATFORM_CERT_PATH");
    if (!path) {
      return undefined;
    }

    return this.readPemFromFile(path);
  }

  private readWechatPayPublicKeyPem(): string | undefined {
    const direct =
      this.readConfig("WECHAT_PAY_PUBLIC_KEY_PEM") ??
      this.readConfig("WECHATPAY_PUBLIC_KEY_PEM");
    if (direct) {
      return this.normalizePemOrPath(direct);
    }

    const path =
      this.readConfig("WECHAT_PAY_PUBLIC_KEY_PATH") ??
      this.readConfig("WECHATPAY_PUBLIC_KEY_PATH");
    if (!path) {
      return undefined;
    }

    return this.readPemFromFile(path);
  }

  private normalizePemOrPath(value: string): string {
    const normalized = value.replace(/\\n/g, "\n").trim();
    if (normalized.includes("BEGIN ")) {
      return normalized;
    }
    return this.readPemFromFile(normalized);
  }

  private readPemFromFile(filePath: string): string {
    const fullPath = this.isAbsolutePath(filePath)
      ? filePath
      : join(process.cwd(), filePath);
    return readFileSync(fullPath, "utf8").replace(/\\n/g, "\n").trim();
  }

  private isAbsolutePath(filePath: string): boolean {
    return /^(?:[a-zA-Z]:[\\/]|\/)/.test(filePath);
  }

  private readHeader(headers: RequestHeaders, key: string): string | undefined {
    const lowerKey = key.toLowerCase();
    const value = headers[lowerKey] ?? headers[key];
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed ? trimmed : undefined;
    }
    if (Array.isArray(value) && value.length > 0) {
      const first = String(value[0] ?? "").trim();
      return first ? first : undefined;
    }
    return undefined;
  }

  private isPseudoOpenid(openid: string): boolean {
    return openid.startsWith("wx_") || openid.startsWith("dev_");
  }

  private async assertOrderTaskEligible(
    userId: string,
    productCode: string,
    rawTaskId?: string,
  ): Promise<void> {
    const taskId = String(rawTaskId || "").trim();
    if (productCode !== HD_UNLOCK_PRODUCT_CODE) {
      return;
    }

    if (!taskId) {
      throw new BadRequestException("taskId is required for HD unlock orders.");
    }

    const task = await this.prisma.photoTask.findFirst({
      where: {
        id: taskId,
        userId,
      },
      select: {
        id: true,
        status: true,
        isHdUnlocked: true,
      },
    });

    if (!task) {
      throw new NotFoundException("Task not found.");
    }
    if (task.status !== TaskStatus.succeeded) {
      throw new BadRequestException("Task is not completed yet.");
    }
    if (task.isHdUnlocked) {
      throw new BadRequestException("Task is already unlocked.");
    }
  }

  private assertDevPaySafeOnBoot(): void {
    if (this.isProductionLikeEnv() && this.readBooleanEnv("ENABLE_DEV_PAY", false)) {
      throw new Error(
        "Unsafe config: ENABLE_DEV_PAY=true is not allowed in production/staging.",
      );
    }
  }

  private assertMockPaidAccess(userId: string): void {
    if (this.isProductionLikeEnv()) {
      throw new ForbiddenException("mock-paid is disabled in production/staging.");
    }

    const adminUsers = this.getDevPayAdminUsers();
    if (adminUsers.size < 1) {
      throw new ForbiddenException(
        "mock-paid is forbidden: DEV_PAY_ADMIN_USER_IDS is empty.",
      );
    }

    if (!adminUsers.has("*") && !adminUsers.has(userId)) {
      throw new ForbiddenException("No permission to call mock-paid.");
    }
  }

  private getDevPayAdminUsers(): Set<string> {
    const raw =
      this.readConfig("DEV_PAY_ADMIN_USER_IDS") ??
      this.readConfig("PAYMENT_DEV_ADMIN_USER_IDS") ??
      "";
    const users = raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    return new Set(users);
  }

  private isProductionLikeEnv(): boolean {
    const env = (this.readConfig("NODE_ENV") ?? "development").toLowerCase();
    return env === "production" || env === "staging";
  }

  private readBooleanEnv(name: string, fallback: boolean): boolean {
    const raw = this.readConfig(name);
    if (!raw) {
      return fallback;
    }
    return raw.toLowerCase() === "true";
  }

  private readPositiveIntEnv(name: string, fallback: number): number {
    const raw = this.readConfig(name);
    if (!raw) {
      return fallback;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value <= 0) {
      return fallback;
    }
    return Math.floor(value);
  }

  private getProductPacks(): ProductPack[] {
    const hdUnlockTitle =
      this.readConfig("HD_UNLOCK_TITLE") ?? DEFAULT_HD_UNLOCK_TITLE;
    const hdUnlockCredits = this.readPositiveIntEnv(
      "HD_UNLOCK_CREDITS",
      DEFAULT_HD_UNLOCK_CREDITS,
    );
    const hdUnlockAmountFen = this.readPositiveIntEnv(
      "HD_UNLOCK_AMOUNT_FEN",
      DEFAULT_HD_UNLOCK_AMOUNT_FEN,
    );

    return [
      {
        code: HD_UNLOCK_PRODUCT_CODE,
        title: hdUnlockTitle,
        credits: hdUnlockCredits,
        amountFen: hdUnlockAmountFen,
      },
      ...BASE_PRODUCT_PACKS.map((item) => ({ ...item })),
    ];
  }

  private readConfig(name: string): string | undefined {
    const value = this.config.get<string>(name);
    if (!value) {
      return undefined;
    }
    const trimmed = value.trim();
    return trimmed ? trimmed : undefined;
  }

  private normalizeText(value: unknown): string {
    if (typeof value !== "string") {
      return "";
    }
    return value.trim();
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }
    return String(error);
  }

  private toInputJsonValue(value: unknown): Prisma.InputJsonValue {
    if (value === undefined || value === null) {
      return {};
    }
    return value as Prisma.InputJsonValue;
  }
}

