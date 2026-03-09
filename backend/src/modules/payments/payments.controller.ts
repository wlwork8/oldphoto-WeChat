import { Body, Controller, Get, HttpCode, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUserId } from "../../common/decorators/current-user-id.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { CreateOrderDto } from "./dto/create-order.dto";
import { PaymentsService } from "./payments.service";

@Controller("pay")
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Public()
  @Get("products")
  listProducts(): ReturnType<PaymentsService["listProducts"]> {
    return this.paymentsService.listProducts();
  }

  @Public()
  @Get("capabilities")
  getCapabilities(): ReturnType<PaymentsService["getCapabilities"]> {
    return this.paymentsService.getCapabilities();
  }

  @Post("orders")
  createOrder(
    @CurrentUserId() userId: string,
    @Body() dto: CreateOrderDto,
  ): ReturnType<PaymentsService["createOrder"]> {
    return this.paymentsService.createOrder(userId, dto);
  }

  @Get("orders/:orderId/confirm")
  confirmOrder(
    @CurrentUserId() userId: string,
    @Param("orderId") orderId: string,
  ): ReturnType<PaymentsService["confirmOrder"]> {
    return this.paymentsService.confirmOrder(userId, orderId);
  }

  @Post("orders/:orderId/mock-paid")
  mockPay(
    @CurrentUserId() userId: string,
    @Param("orderId") orderId: string,
  ): ReturnType<PaymentsService["mockPay"]> {
    return this.paymentsService.mockPay(userId, orderId);
  }

  @Public()
  @HttpCode(200)
  @Post("wechat/notify")
  notify(
    @Req() req: Request & { rawBody?: Buffer },
    @Body() payload: Record<string, unknown>,
  ): ReturnType<PaymentsService["handleWechatNotify"]> {
    const rawBody = req.rawBody?.toString("utf8") ?? JSON.stringify(payload ?? {});
    return this.paymentsService.handleWechatNotify(
      payload,
      req.headers as Record<string, string | string[] | undefined>,
      rawBody,
    );
  }
}
