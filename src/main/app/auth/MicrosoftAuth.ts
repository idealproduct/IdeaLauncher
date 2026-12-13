import {
  PublicClientApplication,
  type AuthenticationResult,
  type Configuration,
} from "@azure/msal-node";
import { MicrosoftAuthenticator } from "@xmcl/user/dist/index.js";
import { app, safeStorage } from "electron";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const scopes = ["XboxLive.signin", "offline_access"];
const redirectUri = "http://localhost:25555/auth";
export interface MinecraftAccount {
  id: string;
  username: string;
  minecraftAccessToken: string;
  expiresIn: number;
  expiresAt?: number;
  xboxXuid: string;
  xboxUhs: string;
  avatar?: string;
  microsoftHomeAccountId?: string;
}

export class MicrosoftAuth {
  private msal: PublicClientApplication;
  private pending: Promise<unknown> = Promise.resolve();
  private xmcl = new MicrosoftAuthenticator();
  constructor() {
    const cacheFile = join(app.getPath("userData"), "microsoft-cache.enc");
    const config: Configuration = {
      auth: {
        clientId: "f930789e-31a6-4b74-9ef3-cb3939f7f0dd",
        authority: "https://login.microsoftonline.com/consumers",
      },
      cache: {
        cachePlugin: {
          beforeCacheAccess: async (context) => {
            try {
              context.tokenCache.deserialize(
                safeStorage.decryptString(await readFile(cacheFile)),
              );
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                throw new Error(
                  "Unable to read encrypted Microsoft session; please sign in again",
                );
            }
          },
          afterCacheAccess: async (context) => {
            if (!context.cacheHasChanged) return;
            if (!safeStorage.isEncryptionAvailable())
              throw new Error("Secure Microsoft session storage unavailable");
            await mkdir(app.getPath("userData"), { recursive: true });
            await writeFile(
              cacheFile + ".tmp",
              safeStorage.encryptString(context.tokenCache.serialize()),
              { mode: 0o600 },
            );
            await rename(cacheFile + ".tmp", cacheFile);
          },
        },
      },
    };
    this.msal = new PublicClientApplication(config);
  }
  async getLoginUrl(): Promise<string> {
    return this.msal.getAuthCodeUrl({
      scopes,
      redirectUri,
      prompt: "select_account",
    });
  }
  async login(code: string): Promise<MinecraftAccount> {
    return this.exclusive(async () => {
      const result = await this.msal.acquireTokenByCode({
        code,
        scopes,
        redirectUri,
      });
      return this.toMinecraft(result);
    });
  }
  async refresh(account: MinecraftAccount): Promise<MinecraftAccount> {
    return this.exclusive(async () => {
      if (!account.microsoftHomeAccountId)
        throw new Error("此帳號需重新登入一次，才能啟用自動更新授權");
      const cached = await this.msal
        .getTokenCache()
        .getAccountByHomeId(account.microsoftHomeAccountId);
      if (!cached) throw new Error("Microsoft 授權快取已失效，請重新登入");
      const result = await this.msal.acquireTokenSilent({
        account: cached,
        scopes,
        forceRefresh: true,
      });
      const renewed = await this.toMinecraft(result);
      if (renewed.id !== account.id)
        throw new Error(
          "Renewed Minecraft account does not match the selected account",
        );
      return { ...account, ...renewed };
    });
  }
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.pending.catch(() => undefined).then(work);
    this.pending = pending;
    return pending;
  }
  private async toMinecraft(
    result: AuthenticationResult | null,
  ): Promise<MinecraftAccount> {
    if (!result?.accessToken) throw new Error("Microsoft access token missing");
    const xbox = await this.xmcl.acquireXBoxToken(result.accessToken);
    const xsts = xbox.minecraftXstsResponse;
    const user = xsts.DisplayClaims.xui[0];
    const minecraft = await this.xmcl.loginMinecraftWithXBox(
      user.uhs,
      xsts.Token,
    );
    const response = await fetch(
      "https://api.minecraftservices.com/minecraft/profile",
      {
        headers: { Authorization: `Bearer ${minecraft.access_token}` },
        signal: AbortSignal.timeout(30_000),
      },
    );
    if (!response.ok) throw new Error("Unable to get Minecraft profile");
    const profile = await response.json();
    return {
      id: profile.id,
      username: profile.name,
      minecraftAccessToken: minecraft.access_token,
      expiresIn: minecraft.expires_in,
      expiresAt: Date.now() + minecraft.expires_in * 1000,
      xboxXuid: user.xid,
      xboxUhs: user.uhs,
      microsoftHomeAccountId: result.account?.homeAccountId,
    };
  }
}
let shared: MicrosoftAuth | undefined;
export function microsoftAuth(): MicrosoftAuth {
  return (shared ??= new MicrosoftAuth());
}
