import { createHmac, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { StorageService } from "../storage/storage.service";

@Injectable()
export class UploadService {
  constructor(private readonly storageService: StorageService) {}

  issueUploadPolicy(userId: string): {
    mock: boolean;
    endpoint: string;
    keyPrefix: string;
    expireAt: string;
    formData?: Record<string, string>;
    directUploadUrl?: string;
  } {
    const { bucket, endpoint, accessKeyId, accessKeySecret } =
      this.storageService.getOssConfig();

    const keyPrefix = `raw/${userId}/${new Date().toISOString().slice(0, 10)}/`;
    const expireMs = Date.now() + 10 * 60 * 1000;
    const expireAt = new Date(expireMs).toISOString();

    if (!bucket || !endpoint || !accessKeyId || !accessKeySecret) {
      return {
        mock: true,
        endpoint: this.storageService.getPublicBaseUrl(),
        keyPrefix: "local/",
        expireAt,
        directUploadUrl: `${this.storageService.getPublicBaseUrl()}/v1/upload/direct`,
      };
    }

    const policy = {
      expiration: expireAt,
      conditions: [
        ["starts-with", "$key", keyPrefix],
        ["content-length-range", 0, 10 * 1024 * 1024],
      ],
    };

    const encodedPolicy = Buffer.from(JSON.stringify(policy)).toString("base64");
    const signature = createHmac("sha1", accessKeySecret)
      .update(encodedPolicy)
      .digest("base64");

    return {
      mock: false,
      endpoint: `https://${bucket}.${endpoint}`,
      keyPrefix,
      expireAt,
      formData: {
        key: `${keyPrefix}${randomUUID()}`,
        policy: encodedPolicy,
        OSSAccessKeyId: accessKeyId,
        signature,
        success_action_status: "200",
      },
    };
  }
}
