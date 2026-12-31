// apps/api/src/scripts/export-openapi.ts —— 导出 OpenAPI 契约（不启动 HTTP）
// 由 scripts/gen-sdk.mjs 调用：node apps/api/dist/scripts/export-openapi.js
import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { AppModule } from "../app.module.js";

// PrismaClient 在无库环境（CI 的 sdk 生成步骤）下也要能构造；此处只导出文档，不连库。
process.env.DATABASE_URL ??= "postgresql://app_business:openapi@localhost:5432/openapi";

// Nest 12 把选项声明为仅含可选字段的 class，官方用法即传对象字面量；不涉及构造逻辑。
// eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment
const app = await NestFactory.create(AppModule, { logger: false });
const config = new DocumentBuilder()
  .setTitle("真工明账 API")
  .setDescription("V2.0 契约：由 Nest 控制器自动导出，禁止手改生成物")
  .setVersion("1.0.0")
  .build();
const document = SwaggerModule.createDocument(app, config);
writeFileSync("openapi.json", `${JSON.stringify(document, null, 2)}\n`);
await app.close();
console.log("openapi.json exported");
