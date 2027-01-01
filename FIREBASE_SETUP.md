# Firebase Google 登入與雲端持倉同步設定（股票測試2027）

本網站沿用你在 `RobertLin96` 已建立的免費 Spark 方案 Firebase 專案 `project-2675303080804209126`，並透過 Firebase Authentication（Google 登入）與 Firestore 為每位使用者提供獨立的雲端持倉儲存空間。

## 1. 資料隔離與儲存路徑

為了與你其他網站（如 Daymark 的 `events`、`goals`）完全隔離且不互相影響，**股票測試2027** 將每位使用者的投資紀錄獨立儲存在以下路徑：

```text
/users/{uid}/stockTest2027/portfolio
```

該文件儲存：
- `positions`：追蹤中的買進與加倉紀錄（含各倉日期、成交價、股數與進場 N 值）
- `closed`：已結案的停損／停利交易紀錄
- `settings`：總投資本金與單倉風險比例

## 2. 安全規則（已與現有規則完全相容）

既有 Firestore 正式版安全規則如下，已天然涵蓋 `/users/{userId}/stockTest2027/portfolio` 路徑，只允許登入者讀寫自己 UID 底下的資料：

```text
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
  }
}
```

## 3. 授權網域確認

請確認在 **Firebase Console → Authentication → Settings → Authorized domains（授權網域）** 中已加入：

- `robertlin96.github.io`

（因為與你的其他 GitHub Pages 網站共用同一個 `robertlin96.github.io` 網域，若之前已加入即可直接使用，無需重複設定。）

## 4. 使用流程說明

1. **未登入（訪客模式）**：所有買進紀錄儲存在目前瀏覽器的 `localStorage`。
2. **點擊「使用 Google 登入」**：
   - 若該 Google 帳號是第一次使用本網站，系統會把目前瀏覽器裡的本機持倉自動遷移至雲端。
   - 若該帳號先前已有雲端紀錄，則會直接載入並開啟即時多裝置同步（手機與電腦同步更新）。
3. **登出後**：雲端持倉安全留在該 Google 帳戶中，瀏覽器畫面會清空並回到訪客本機模式，方便多人共用設備或切換不同帳戶。

> 本設定全程維持在 Firebase **Spark 免費方案**，不需綁定帳單或付費後端。
