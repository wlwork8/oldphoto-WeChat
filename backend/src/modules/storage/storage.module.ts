import { Module } from "@nestjs/common";
import { StoragePublicController } from "./storage-public.controller";
import { StorageService } from "./storage.service";

@Module({
  controllers: [StoragePublicController],
  providers: [StorageService],
  exports: [StorageService],
})
export class StorageModule {}
