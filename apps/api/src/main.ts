// apps/api/src/main.ts —— 服务入口；配置不合法启动即失败
import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { loadConfig } from "./common/config.js";

async function bootstrap(): Promise<void> {
  const config = loadConfig(process.env);
  const app = await NestFactory.create(AppModule);
  await app.listen(config.PORT);
}

await bootstrap();
