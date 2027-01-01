# 期末提報「這個殼以！」整合網站：測試版和正式版

把投資（PitchMarket）、學生互評、道具擺位、業師評分、助教後台、現場大螢幕放在同一個網站，登入後依身分進到對的畫面。

這份程式建兩個網站：**測試版**（`…/beta/`，假資料，可以切換情境）和 1/14 **正式用的**（`…/final/`，見「[正式版](#正式版)」）。

從 [`invest/`](../invest/) 複製出來另外改，資料表放在自己的 `lab` schema、函式都叫 `lab_*`、瀏覽器儲存的鍵都用 `lab.` 開頭，不會碰到正式投資網的資料。**名單、組名、業師、評語全部是假的**，真的名單、生日、成績不能放進這個 repo（它是公開的）。

| 路徑 | 給誰用 |
|---|---|
| `./` | 所有人登入。不用登入可以先看現場模擬圖（`#3d`、`#2d`）。學生：投資＋道具擺位＋互評；業師：評分＋投資；老師、助理、來賓：投資；後台帳號：進助教後台 |
| `./admin/` | 助教後台：事前準備、當天現場、業師評分、學生互評、結算輸出、道具擺位、3D 預演 |
| `./screen/` | 場控台：同一台電腦接 LED 牆和電視，在這裡打開兩個視窗、選各自要放什麼（不用登入，只影響這台電腦） |
| `./screen/?led` | LED 牆：平常放主視覺，中場休息加倒數，頒獎和散場跟著後台 |
| `./screen/?tv` | 電視：平常放投資即時，中場休息換成 3D 場景加倒數（後台「3D 預演」可以關掉），頒獎和散場跟著後台 |

## 在自己的電腦跑

```bash
npm ci
npm run build:local && npm start      # http://localhost:8787 ，後台密碼 admin（只有本機）
```

`SCENE=peer|live|dark|break|award` 決定一開始的情境（互評期間、提報現場、暗盤倒數、中場休息、準備頒獎），後台最上面也可以切換。
假帳號：學生王小明（兩堂都修）、許家豪（週三）、徐子軒（週四），密碼 `0101`；業師A 到業師G，密碼 `1001` 到 `1007`；測試老師 `2001`、測試助理 `3001`；來賓用投資名人的暱稱，巴菲特 `4001`、郭台銘 `4002`，照順序到孫正義 `4008`。網路上的測試版，業師的密碼在後台改過，登入頁的「業師A」「業師D」只會填好名字，密碼要自己打。

後台帳號：啟動時加 `ADMIN_NAME=名字 ADMIN_PIN=密碼`，在登入頁登入就進後台。

正式使用時，業師、老師、助理、來賓的帳號由助教在後台「名牌帳號」建立，密碼是隨機 4 碼數字，下載清單後印在名牌背面。業師也可以整堂課用同一組：「業師名單」最下面的「一堂課用同一組密碼」。那樣知道密碼的人可以用任何一位的名字評分，實際的密碼不要寫進 repo。

## 檔案

| 位置 | 內容 |
|---|---|
| `supabase/schema.sql` | 投資：資料表、規則、登入、後台（由投資網改名而來） |
| `supabase/score.sql` | 業師評分、天使投資獎、學生互評、道具擺位、各組資料、學期成績、匯出 |
| `supabase/test-seed.sql` | **只給測試版**的假資料和情境切換，正式版不要執行 |
| `shared/` | 前後端共用的型別、計分、Excel 匯出 |
| `src/` | 網頁（Preact）；`src/demo/` 是整個後端跑在瀏覽器裡的預覽版 |
| `server/` | 本機伺服器：PGlite，或設 `DATABASE_URL` 連真的 Postgres |

三個 SQL 檔都可以重複執行，順序是 schema → score → test-seed。

## 測試

```bash
npm run typecheck && npm test         # 型別、規則、成績、Excel
npm run test:e2e                      # Chromium 走完整流程
PG_TEST_URL=postgres://… npx vitest run tests/postgres.test.ts      # 真的 Postgres：權限、封盤競賽、鎖死
BASE=http://localhost:8787 ADMIN_PW=admin USERS=50 SECONDS=60 node scripts/load-test.mjs
npm run build:demo                    # 預覽版：一個 index.html，不用伺服器
```

壓力測試會把資料切回「提報現場」情境，只肯在測試版上執行。

## 部署

推到預設分支時，`.github/workflows/deploy.yml` 會把它建到 `…/beta/` 和 `…/final/`。這裡的步驟沒有過，整次部署就停下來，網站都留在上一版。
資料庫的函式不會自動更新：改了 `supabase/*.sql`，要先套到資料庫（`lab` 和 `expo` 都要），再合併。
後台有兩種進法，都用 SQL 設定，**名字和密碼不要寫進 repo**：

- 後台帳號（`select lab.set_admin_account('名字', '密碼')`，正式版把 `lab` 換成 `expo`）：在登入頁登入就進後台，12 小時後要重新登入。連錯 3 次鎖 5 分鐘、6 次 30 分鐘、之後每 3 次 12 小時；已經登入的不受影響。換一個名字執行不會取代舊的；要撤掉某一個：`delete from lab.account where name = '名字' and role = 'admin'`，登入中的也馬上失效
- 備用密碼（`select lab.set_admin_password('…')`）：帳號被鎖住時，在 `./admin/` 用它進來解鎖。要 12 個字以上、猜不到的（短的會跟著 IP 一起被鎖，也擋不住一直猜的人）

學生、業師、老師、助理、來賓的密碼只有 4 碼，所以猜錯會鎖：同一個來源 IP 對同一個名字錯 5 次鎖 1 分鐘、10 次 30 分鐘、之後每 5 次 12 小時。只鎖那個 IP，本人換一個網路還能登入；換很多 IP 猜的，總共每 50 次整個帳號鎖 12 小時。後台「事前準備 → 學生密碼」可以一次全部解鎖。

## 正式版

`npm run build:final` 用同一份程式建正式版，只把名字裡的 `lab` 換成 `expo`（`scripts/final-names.mjs`）：資料表 `expo.*`、函式 `expo_*`、瀏覽器儲存的鍵 `expo.`，和測試版完全分開。所以程式裡用到這些名字的地方一律直接寫 `lab`，不要自己拼字串。

- 建資料庫：`supabase/final-from-beta.sql` 照測試版的資料庫做一份空的（或用 `node scripts/final-sql.mjs` 印出完整的 SQL），再執行 `supabase/final-copy.sql`，從投資網複製學生名單和密碼雜湊、從測試版複製後台帳號。兩個來源都只讀。名單只複製這一次，之後加人、換組都在正式版後台「事前準備」匯入
- 之後改了資料庫函式：`node scripts/final-sql.mjs` 印出來的可以重複執行，不會動到已經填的資料
- 沒有測試帳號、情境按鈕和 `test-seed.sql`
- 3D 預演頁要另外放：`upload-page.mjs` 前面加 `FINAL=1`，或在正式版的後台按「換新版」
- Spotify 應用程式的 Redirect URI 要加上正式版後台的網址

## 道具擺位

學生登入後在「道具」填自己那一組上台時，電視、鏡頭和自己帶的道具要放在哪裡。

- 一組一份（`lab.placement`），同組的人都能填、都能改；有人填過時先顯示是誰、什麼時候、填了什麼，再問要不要修改。每存一次留一筆（`lab.placement_log`），後台看得到之前的內容
- 填的時候有組員先存了，資料庫不會蓋掉（`lab_placement_save` 的 `base`），畫面把兩份並排，選要留哪一份。填到一半的內容留在那台裝置，下次接著填
- 位置在 3D 預演頁的「各組擺位」上擺：同一份 `public` 頁面，先設 `window.EMBED = true` 就只剩 2D 圖和擺位那一塊，用 postMessage 溝通（`src/ui/PlacePlan.tsx` 最上面有寫）。圖打不開時可以改用文字寫
- 存的是那一頁的代碼（例如 `2-0y1p6`）和它翻成的文字。代碼會用 `window.PICKED` 帶回去，後台的 3D 預演、登入頁的模擬圖、電視的中場畫面都照各組填的擺。**開始收以後，預演頁的道具順序（`setup.js` 的 `ITEMS`）不能改**，不然舊代碼會對錯道具
- 組別對應：組名開頭的組號，週三第 4 組是 `vsai-4`、週四第 2 組是 `cross-2`（`lab.stage_id`）
- 後台「道具擺位」可以停止收件、重新開放，複製還沒填的組去提醒

## 主視覺

`src/assets/key-visual.svg` 是設計原檔轉的：文字（俐方體 11 號，SIL Open Font License 1.1）轉成外框，再用 svgo 縮小。換圖時也要先把文字轉外框，不然沒裝字型的電腦會跑掉。

登入頁的開場動畫（`src/ui/Intro.tsx`、`src/ui/introScene.ts`）用同一張主視覺：蛋、小雞、背景的文字符號抄在 `src/ui/introData.ts`，走勢線爬上來撞出裂縫，蛋殼打開。網址加 `?intro=1` 再播一次、`?intro=0` 不播。

## 背景音樂

後台「當天現場」可以放 Spotify 播放清單，給開場前、中場休息和散場用。每一台開著後台的電腦都能按，聲音只從按過「用這台電腦播」的那一台出來，那個分頁要一直開著。

- 第一次用要在 Spotify 開發者網站建立應用程式（Premium 帳號），Redirect URI 填後台自己的網址（卡片上有寫，換網址就要一起換），把 Client ID 貼到後台。用 PKCE 登入，**沒有 Client secret**；登入憑證只留在播放的那台電腦的瀏覽器裡
- 按播放時會記下流程在哪一段（`shared/music.ts` 的 `musicMoment`）：第一組上台前 5 分鐘開場、開盤、中場倒數結束、頒獎、總結，只要走到下一段，播放的電腦就漸弱停下來，之後不會自己再響。連不上伺服器超過 30 秒也會停
- 開場前、中場休息、散場有在播的時候，LED 牆和電視會放專輯封面、歌名、歌手（`src/ui/NowPlaying.tsx`，資料來自 `lab_now_playing`）。封面照 Spotify 的規範：整張放、不裁切、不疊字，旁邊有 Spotify 的標誌
- 散場：頒獎和總結走完後，後台的大按鈕是「散場」，兩個螢幕換成主視覺，可以再按播放
- 程式：`src/ui/spotify.ts` 登入和官方播放器、`src/ui/music-player.ts` 播放的電腦怎麼照指令做、`src/ui/use-music.ts` 後台共用、`src/pages/AdminMusic.tsx` 畫面。測試用假的播放器，**真的 Spotify 要用真帳號在現場那台電腦試過**

## 後台的 3D 預演

頁面裡有學生姓名和各組簡報，**不能放進這個 repo**，所以存在資料庫的 `lab.site_page`，登入後台才看得到，用沙盒 iframe 打開。同一份檔案會另外包成電視版（`lab.site_page` 的 `tv`）：真名換成代號、不含各組簡報，中場休息時給 `./screen/?tv` 用，不用登入就拿得到。登入頁的「現場模擬圖」是第三份（`public`）：不用登入，移到頭上才出現名字，不含各組簡報。換新版有兩種做法，三份會一起更新：

- 後台「3D 預演」按「換新版」，把資料夾裡的 `index.html` 和所有 `.js` 一起選起來
- `BASE=https://….supabase.co API_KEY=<publishable key> ADMIN_PW=<後台密碼> node scripts/upload-page.mjs <資料夾>`
