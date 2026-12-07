import { Module } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';
import { CrdtService } from './crdt/crdt.service';
import { RoomsController } from './rooms.controller';

@Module({
  controllers: [RoomsController],
  providers: [PrismaService, CrdtService],
})
export class AppModule {}
