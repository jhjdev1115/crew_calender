import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { t } from "./i18n";

export type NativePushPermission = "unsupported" | "default" | "denied" | "granted";

export const getNativePushPermission = async (): Promise<NativePushPermission> => {
  if (!Capacitor.isNativePlatform()) return "unsupported";
  const permission = await PushNotifications.checkPermissions();
  if (permission.receive === "granted") return "granted";
  if (permission.receive === "denied") return "denied";
  return "default";
};

// shortcut: iOS 앱은 APNs 토큰 전달과 서버 발송이 아직 없어 푸시를 받을 수 없다. APNs 키를 붙이면 이 가드를 지운다.
export const nativePushUnavailable = () => Capacitor.getPlatform() === "ios";

export const registerNativePush = async (): Promise<string> => {
  if (!Capacitor.isNativePlatform()) {
    throw new Error(t("네이티브 앱에서만 사용할 수 있습니다."));
  }

  const permission = await PushNotifications.requestPermissions();
  if (permission.receive !== "granted") {
    throw new Error(t("알림 권한이 허용되지 않았습니다."));
  }

  return new Promise<string>(async (resolve, reject) => {
    // 토큰이 끝내 안 오면 화면이 "연결 중"에 영원히 멈춘다
    window.setTimeout(() => reject(new Error(t("알림을 연결하지 못했어요."))), 15_000);
    const registration = await PushNotifications.addListener(
      "registration",
      async ({ value }) => {
        await registration.remove();
        await registrationError.remove();
        resolve(value);
      },
    );
    const registrationError = await PushNotifications.addListener(
      "registrationError",
      async (error) => {
        await registration.remove();
        await registrationError.remove();
        reject(new Error(error.error));
      },
    );
    await PushNotifications.register();
  });
};

export const installNativeNotificationNavigation = async () => {
  if (!Capacitor.isNativePlatform()) return;
  await PushNotifications.addListener(
    "pushNotificationActionPerformed",
    ({ notification }) => {
      const url = notification.data?.url;
      if (typeof url === "string" && url.startsWith("/")) {
        window.location.assign(url);
      }
    },
  );
};
