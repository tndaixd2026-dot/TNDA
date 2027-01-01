// 正式版和測試版是同一份程式：建置和建資料庫時，把名字裡的 lab 換成 expo，兩邊就完全分開
// （資料表 lab.* 對 expo.*、函式 lab_* 對 expo_*、瀏覽器儲存的鍵 lab. 對 expo.）。
// 所以程式裡用到這些名字的地方一律寫 lab，不要自己拼字串（例如 'la' + 'b_'）。
export const finalNames = (text) => text.replace(/(?<![A-Za-z0-9_])lab(?![A-Za-z0-9])/g, 'expo');
