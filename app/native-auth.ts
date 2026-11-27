import { Capacitor } from "@capacitor/core";
import { FirebaseAuthentication } from "@capacitor-firebase/authentication";
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  OAuthProvider,
  sendEmailVerification,
  signInWithEmailAndPassword,
  reauthenticateWithCredential,
  signInWithCredential,
  signInWithPopup,
  signOut,
  type AuthCredential,
  type User,
} from "firebase/auth";
import { firebaseAuth } from "./firebase-client";

export const isNativeApp = () => Capacitor.isNativePlatform();

type Provider = "google" | "apple";

const getNativeGoogleCredential = async () => {
  const result = await FirebaseAuthentication.signInWithGoogle();
  const idToken = result.credential?.idToken;
  const accessToken = result.credential?.accessToken;

  if (!idToken && !accessToken) {
    throw new Error("Google 로그인 인증 정보를 받지 못했습니다.");
  }

  return GoogleAuthProvider.credential(idToken ?? null, accessToken ?? null);
};

const getNativeAppleCredential = async () => {
  const result = await FirebaseAuthentication.signInWithApple();
  const idToken = result.credential?.idToken;
  if (!idToken) throw new Error("Apple 로그인 인증 정보를 받지 못했습니다.");
  // 플러그인이 만든 원본 nonce를 Firebase에 넘겨야 토큰 재사용 공격을 막는다
  return new OAuthProvider("apple.com").credential({
    idToken,
    rawNonce: result.credential?.nonce,
  });
};

const nativeCredential = (provider: Provider): Promise<AuthCredential> =>
  provider === "apple" ? getNativeAppleCredential() : getNativeGoogleCredential();

const webProvider = (provider: Provider) =>
  provider === "apple" ? new OAuthProvider("apple.com") : new GoogleAuthProvider();

const signInWith = async (provider: Provider) => {
  if (!isNativeApp()) return signInWithPopup(firebaseAuth, webProvider(provider));
  return signInWithCredential(firebaseAuth, await nativeCredential(provider));
};

export const signInWithGoogle = () => signInWith("google");
export const signInWithApple = () => signInWith("apple");

// 이메일 로그인은 App Store 심사용 데모 계정을 위한 것이라 가입 없이 로그인만 연다(계정은 Firebase 콘솔에서 만든다)
export const isUnverifiedEmailUser = (user: User) =>
  !user.emailVerified && user.providerData.some((p) => p.providerId === "password");

export const signInWithEmail = async (email: string, password: string) => {
  const result = await signInWithEmailAndPassword(firebaseAuth, email, password);
  // 서버는 인증된 이메일만 받으므로, 처음 로그인하면 인증 메일을 보내고 로그아웃시킨다
  if (isUnverifiedEmailUser(result.user)) {
    await sendEmailVerification(result.user);
    await signOut(firebaseAuth);
    throw Object.assign(new Error("email-not-verified"), { code: "auth/email-not-verified" });
  }
  return result;
};

// 계정 삭제 전 재인증: 사용자가 가입한 방식(Google/Apple)으로 다시 로그인시킨다
export const reauthenticate = async (user: User, askPassword?: () => string | null) => {
  if (user.providerData.some((p) => p.providerId === "password") && user.email) {
    const password = askPassword?.();
    if (!password) throw new Error("비밀번호를 입력해야 계정을 삭제할 수 있어요.");
    return reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  }
  const provider: Provider = user.providerData.some((p) => p.providerId === "apple.com")
    ? "apple"
    : "google";

  if (!isNativeApp()) {
    const result = await signInWithPopup(firebaseAuth, webProvider(provider));
    if (result.user.uid !== user.uid) {
      await signOut(firebaseAuth);
      throw new Error("현재 계정과 동일한 계정으로 다시 로그인해주세요.");
    }
    return result;
  }

  return reauthenticateWithCredential(user, await nativeCredential(provider));
};

export const signOutEverywhere = async () => {
  await signOut(firebaseAuth);
  if (isNativeApp()) {
    await FirebaseAuthentication.signOut();
  }
};
