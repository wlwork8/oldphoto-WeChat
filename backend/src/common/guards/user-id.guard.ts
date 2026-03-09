import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { AuthTokenService } from "../../modules/auth/auth-token.service";
import { IS_PUBLIC_KEY } from "../constants/metadata.constant";

type RequestWithUser = {
  headers: Record<string, string | string[] | undefined>;
  userId?: string;
};

@Injectable()
export class UserIdGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authTokenService: AuthTokenService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const authorization = this.readHeader(request.headers, "authorization");
    if (!authorization) {
      throw new UnauthorizedException("Missing Authorization Bearer token.");
    }
    if (!authorization.toLowerCase().startsWith("bearer ")) {
      throw new UnauthorizedException("Invalid Authorization header format.");
    }

    const token = authorization.slice(7).trim();
    if (!token) {
      throw new UnauthorizedException("Missing Authorization Bearer token.");
    }

    const verified = this.authTokenService.verifyToken(token);
    request.userId = verified.userId;
    return true;
  }

  private readHeader(
    headers: Record<string, string | string[] | undefined>,
    key: string,
  ): string | undefined {
    const value = headers[key] ?? headers[key.toLowerCase()];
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
}
