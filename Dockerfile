# 使用官方的 Node.js 輕量級-alpine linux環境作為基底
FROM node:20-alpine

# 在容器建立app並進入
WORKDIR /app

# 將 package.json 與 package-lock.json 複製到容器內
COPY package*.json ./

# 安裝套件
RUN npm ci

# 將專案內的所有檔案 (包含 app.js) 複製到容器內
COPY . .

# 宣告容器對外開放 3000 port
EXPOSE 3000

# 設定啟動容器時要執行的指令
CMD ["node", "server.js"]
