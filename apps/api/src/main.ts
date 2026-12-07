import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { WebSocketServer } from 'ws';
import { IncomingMessage } from 'http';
import { AppModule } from './app.module';
import { CrdtService } from './crdt/crdt.service';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.enableCors({ origin: true, credentials: true });

  const config = new DocumentBuilder()
    .setTitle('SyncBoard CRDT API')
    .setDescription('Real-Time Multiplayer Yjs CRDT Workspace with Redis Pub/Sub & PostgreSQL Snapshots')
    .setVersion('1.0')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api/docs', app, document);

  const port = Number(process.env.PORT || 4021);
  await app.listen(port, '0.0.0.0');

  const crdtService = app.get(CrdtService);
  const httpServer = app.getHttpServer();
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req: IncomingMessage, socket: any, head: Buffer) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (!url.pathname.startsWith('/ws/')) {
      socket.destroy();
      return;
    }
    const slug = decodeURIComponent(url.pathname.replace(/^\/ws\//, '').split('/')[0] || 'arch-sprint-2026');
    const name = url.searchParams.get('name') || `User-${Math.floor(100 + Math.random() * 900)}`;
    const color = url.searchParams.get('color') || '#6366f1';

    wss.handleUpgrade(req, socket, head, (ws) => {
      void crdtService.handleConnection(ws, slug, name, color);
    });
  });

  console.log(`SyncBoard API & WS listening on http://0.0.0.0:${port}`);
}
bootstrap();
