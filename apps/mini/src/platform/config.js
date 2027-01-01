// apps/mini/src/platform/config.js —— 小程序运行配置（唯一基址配置处；不写任何密钥/口令）
// 部署：小程序经备案域名 + nginx 反代到 api（location /api/ → api:3000），基址写 https://<已备案域名>/api；
// 联调：微信开发者工具勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」，
//       默认值即直连 compose 的 nginx 入口 https://localhost/api（自签证书仅限本地联调）。
// 真机预览/审核（W11）前须替换为已备案且已加入小程序服务器域名白名单的正式域名。
const API_BASE = "https://localhost/api";

module.exports = { API_BASE };
