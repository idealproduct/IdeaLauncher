import { ipcMain } from "electron";
import { OAuthServer } from "../auth/OAuthServer";
import { accountManager } from "../auth/manager";
import { writeLog } from "../logging";

export function registerAuthIPC() {
  ipcMain.handle("auth:microsoft", async () => {
    const oauth = new OAuthServer();

    writeLog("開始 Microsoft 帳號登入", "帳號");
    let account;
    try {
      account = await oauth.login();
    } catch (error) {
      writeLog(
        error instanceof Error ? error.message : "登入失敗",
        "帳號",
        "error",
      );
      throw error;
    }

    accountManager.addAccount(account);
    writeLog("Microsoft 帳號登入完成", "帳號");

    return accountManager
      .getAccounts()
      .find((item) => item.xboxXuid === account.xboxXuid);
  });

  ipcMain.handle("auth:getAccounts", async () => {
    await accountManager
      .getValidSelectedAccount()
      .catch((error) =>
        writeLog(
          error instanceof Error ? error.message : "授權更新失敗",
          "帳號",
          "warn",
        ),
      );

    return accountManager.getAccounts();
  });

  ipcMain.handle("auth:getSelectedAccount", () =>
    accountManager.getSelectedAccountId(),
  );
  ipcMain.handle("auth:setSelectedAccount", (_event, xuid: string) =>
    accountManager.setSelectedAccount(xuid),
  );
  ipcMain.handle("auth:logout", (_event, xuid: string) =>
    accountManager.removeAccount(xuid),
  );
}
