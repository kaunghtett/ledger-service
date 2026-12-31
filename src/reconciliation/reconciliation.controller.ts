import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { DataSource } from 'typeorm';

class AccountMismatch {
  @ApiProperty() accountId: string;
  @ApiProperty() balance: string;
  @ApiProperty() postedTotal: string;
}

class ReconciliationResponse {
  @ApiProperty() balanced: boolean;
  @ApiProperty({ type: [AccountMismatch] }) accountMismatches: AccountMismatch[];
  @ApiProperty({ type: [String] }) unbalancedTransactions: string[];
}

/** Rebuilds every balance from the postings and compares. Trusts nothing the write path cached. */
@ApiTags('reconciliation')
@Controller('reconciliation')
export class ReconciliationController {
  constructor(private readonly dataSource: DataSource) {}

  @Get()
  @ApiOkResponse({ type: ReconciliationResponse })
  check(): Promise<ReconciliationResponse> {
    // REPEATABLE READ: both queries see one snapshot, so transfers in flight cannot cause false alarms.
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const accountMismatches = await manager.query<AccountMismatch[]>(`
        SELECT a.id AS "accountId",
               a.balance::text AS "balance",
               COALESCE(SUM(p.amount), 0)::text AS "postedTotal"
          FROM accounts a
          LEFT JOIN postings p ON p.account_id = a.id
         GROUP BY a.id
        HAVING a.balance <> COALESCE(SUM(p.amount), 0)
      `);
      const unbalanced = await manager.query<{ id: string }[]>(`
        SELECT transaction_id AS id FROM postings GROUP BY transaction_id HAVING SUM(amount) <> 0
      `);
      return {
        balanced: accountMismatches.length === 0 && unbalanced.length === 0,
        accountMismatches,
        unbalancedTransactions: unbalanced.map(({ id }) => id),
      };
    });
  }
}
