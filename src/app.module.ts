import { type DynamicModule, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AccountsController } from './accounts/accounts.controller.js';
import { AccountsService } from './accounts/accounts.service.js';
import type { Config } from './config.js';
import { dataSourceOptions } from './database/data-source-options.js';
import { EventsController } from './events/events.controller.js';
import { HealthController } from './health.controller.js';
import { LedgerService } from './ledger/ledger.service.js';
import { ReplayCache } from './ledger/replay-cache.js';
import { TransfersController } from './ledger/transfers.controller.js';
import { ReconciliationController } from './reconciliation/reconciliation.controller.js';

@Module({})
export class AppModule {
  static register(config: Config): DynamicModule {
    return {
      module: AppModule,
      imports: [TypeOrmModule.forRoot(dataSourceOptions(config))],
      controllers: [
        AccountsController,
        TransfersController,
        EventsController,
        ReconciliationController,
        HealthController,
      ],
      providers: [
        AccountsService,
        LedgerService,
        { provide: ReplayCache, useFactory: () => new ReplayCache(config.redisUrl) },
      ],
    };
  }
}
