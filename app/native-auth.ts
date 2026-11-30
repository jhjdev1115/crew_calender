import { Capacitor } from "@capacitor/core";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  signInWithEmailAndPassword,
  reauthenticateWithCredential,
  revokeAccessToken,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type AuthCredential,
  type User,
} from "firebase/auth";
import { firebaseAuth } from "./firebase-client";
import { t } from "./i18n";

export const isNativeApp = () => Capacitor.isNativePlatform();

type Provider = "google" | "apple";

const getNativeGoogleCredential = async () => {
  const result = await FirebaseAuthentication.signInWithGoogle();
  const idToken = result.credential?.idToken;
  const accessToken = result.credential?.accessToken;

  if (!idToken && !accessToken) {
    throw new Error(t("Google 로그인 인증 정보를 받지 못했습니다."));
  }

  return GoogleAuthProvider.credential(idToken ?? null, accessToken ?? null);
};

const getNativeApple = async () => {
  const result = await FirebaseAuthentication.signInWithApple();
  const idToken = result.credential?.idToken;
  if (!idToken) throw new Error(t("Apple 로그인 인증 정보를 받지 못했습니다."));
  return {
    // 플러그인이 만든 원본 nonce를 Firebase에 넘겨야 토큰 재사용 공격을 막는다
    credential: new OAuthProvider("apple.com").credential({
      idToken,
      rawNonce: result.credential?.nonce,
    }),
    authorizationCode: result.credential?.authorizationCode,
  };
};

const nativeCredential = async (provider: Provider): Promise<AuthCredential> =>
  provider === "apple" ? (await getNativeApple()).credential : getNativeGoogleCredential();

// 계정을 지울 때 Sign in with Apple 연결도 끊는다 (App Store 심사 지침 5.1.1(v)).
// 끊지 못해도 계정 삭제는 계속한다.
// shortcut: 실제 Apple 계정으로는 확인하지 못했다. Firebase 콘솔의 Apple 로그인에 서비스 키가 설정돼 있어야 동작한다.
const revokeApple = async (user: User, token: string, tokenType: "ACCESS_TOKEN" | "CODE") => {
  try {
    if (tokenType === "ACCESS_TOKEN") return await revokeAccessToken(firebaseAuth, token);
    // 앱에서는 access token 대신 authorization code가 온다. 웹 SDK는 이 형식을 안 받아서 REST로 직접 보낸다.
    await fetch(
      `https://identitytoolkit.googleapis.com/v2/accounts:revokeToken?key=${firebaseAuth.app.options.apiKey}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          providerId: "apple.com",
          tokenType,
          token,
          idToken: await user.getIdToken(),
        }),
      },
    );
  } catch {}
};

const webProvider = (provider: Provider) =>
  provider === "apple" ? new OAuthProvider("apple.com") : new GoogleAuthProvider();

const signInWith = async (provider: Provider) => {
  if (!isNativeApp()) return signInWithPopup(firebaseAuth, webProvider(provider));
  return signInWithCredential(firebaseAuth, await nativeCredential(provider));
};

export const signInWithGoogle = () => signInWith("google");
export const signInWithApple = () => signInWith("apple");

// 이메일 로그인은 App Store 심사용 데모 계정을 위한 것이라 가입 없이 로그인만 연다(계정은 Firebase 콘솔에서 만든다)
export const signInWithEmail = (email: string, password: string) =>
  signInWithEmailAndPassword(firebaseAuth, email, password);

// 계정 삭제 전 재인증: 사용자가 가입한 방식(Google/Apple)으로 다시 로그인시킨다
export const reauthenticate = async (user: User, askPassword?: () => string | null) => {
  if (user.providerData.some((p) => p.providerId === "password") && user.email) {
    const password = askPassword?.();
    if (!password) throw new Error(t("비밀번호를 입력해야 계정을 삭제할 수 있어요."));
    return reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  }
  const provider: Provider = user.providerData.some((p) => p.providerId === "apple.com")
    ? "apple"
    : "google";

  if (!isNativeApp()) {
    const result = await signInWithPopup(firebaseAuth, webProvider(provider));
    if (result.user.uid !== user.uid) {
      await signOut(firebaseAuth);
      throw new Error(t("현재 계정과 동일한 계정으로 다시 로그인해주세요."));
    }
    const accessToken =
      provider === "apple" ? OAuthProvider.credentialFromResult(result)?.accessToken : undefined;
    if (accessToken) await revokeApple(user, accessToken, "ACCESS_TOKEN");
    return result;
  }

  if (provider === "apple") {
    const apple = await getNativeApple();
    const result = await reauthenticateWithCredential(user, apple.credential);
    if (apple.authorizationCode) await revokeApple(user, apple.authorizationCode, "CODE");
    return result;
  }
  return reauthenticateWithCredential(user, await getNativeGoogleCredential());
};

export const signOutEverywhere = async () => {
  await signOut(firebaseAuth);
  if (isNativeApp()) {
    await FirebaseAuthentication.signOut();
  }
};
