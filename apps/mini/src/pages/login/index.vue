<!-- apps/mini/src/pages/login/index.vue —— 小程序登录页骨架（W2） -->
<script setup lang="ts">
import { ref } from "vue";
import { request } from "../../platform/request.js";
import { saveSession, type SessionData } from "../../platform/session.js";

const loading = ref(false);
const message = ref("");

function wxLoginCode(): Promise<string> {
  return new Promise((resolve, reject) => {
    uni.login({
      provider: "weixin",
      success: (r) => {
        if (r.code) resolve(r.code);
        else reject(new Error("WX_LOGIN_NO_CODE"));
      },
      fail: (e) => {
        reject(new Error(e.errMsg));
      },
    });
  });
}

async function onLogin(): Promise<void> {
  loading.value = true;
  message.value = "";
  try {
    const code = await wxLoginCode();
    const res = await request<SessionData>("/v1/auth/wechat", { method: "POST", data: { code } });
    if (!res.ok || !res.data) {
      message.value = "登录失败，请联系管理员开通账号";
      return;
    }
    saveSession(res.data);
    uni.reLaunch({ url: "/pages/index/index" });
  } catch {
    message.value = "网络异常，请稍后重试";
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <view class="login">
    <view class="title">真工明账</view>
    <view class="subtitle">工时对账 · 净额服务</view>
    <button :loading="loading" :disabled="loading" @click="onLogin">微信一键登录</button>
    <view v-if="message" class="message">{{ message }}</view>
  </view>
</template>

<style scoped>
.login {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 120rpx 48rpx 0;
}
.title {
  font-size: 48rpx;
  font-weight: 600;
}
.subtitle {
  margin-top: 16rpx;
  color: #666;
  font-size: 28rpx;
}
button {
  margin-top: 80rpx;
  width: 100%;
}
.message {
  margin-top: 32rpx;
  color: #c0392b;
  font-size: 26rpx;
}
</style>
