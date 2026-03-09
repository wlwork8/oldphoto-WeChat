import { Controller, Get, Query } from "@nestjs/common";
import { CurrentUserId } from "../../common/decorators/current-user-id.decorator";
import { ListCreditLedgerDto } from "./dto/list-credit-ledger.dto";
import { CreditsService } from "./credits.service";

@Controller("credits")
export class CreditsController {
  constructor(private readonly creditsService: CreditsService) {}

  @Get("balance")
  async getBalance(
    @CurrentUserId() userId: string,
  ): Promise<{ balance: number }> {
    const balance = await this.creditsService.getBalance(userId);
    return { balance };
  }

  @Get("ledger")
  async getLedger(
    @CurrentUserId() userId: string,
    @Query() query: ListCreditLedgerDto,
  ): Promise<{
    page: number;
    pageSize: number;
    hasMore: boolean;
    total: number;
    items: Array<{
      id: number;
      delta: number;
      reason: string;
      refType: string | null;
      refId: string | null;
      createdAt: string;
    }>;
  }> {
    return this.creditsService.listLedger(userId, query.page, query.pageSize);
  }
}
