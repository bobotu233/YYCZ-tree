const express = require("express");
const sharp = require("sharp");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const app = express();
const PORT = Number(process.env.PORT || 5173);
const PHOTO_DIR = path.resolve(process.env.PHOTO_DIR || path.join(__dirname, "photo-data"));
const UPLOAD_CODE = process.env.UPLOAD_CODE || "";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PHOTOS = 40;
const TYPES = ["image/jpeg", "image/png", "image/webp"];
const PHOTO_NAME = /^[0-9a-f-]{36}\.jpg$/;

app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  next();
});

// 只公开网页需要的文件，不再把整个项目目录当作静态站点。
const publicFiles = [
  "index.html", "styles.css", "app.js", "main.js",
  "store.js", "gesture-learn.js", "hand_landmarker.task",
];
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "index.html")));
for (const file of publicFiles) {
  app.get(`/${file}`, (req, res) => res.sendFile(path.join(__dirname, file)));
}
app.use("/vendor", express.static(path.join(__dirname, "vendor"), { index: false }));
app.use("/music", express.static(path.join(__dirname, "music"), { index: false }));

function photoItem(file) {
  return { url: `/photos/${file}`, name: "遇言成真回忆" };
}

app.get("/photos/:file", (req, res) => {
  if (!PHOTO_NAME.test(req.params.file)) return res.sendStatus(404);
  res.sendFile(req.params.file, { root: PHOTO_DIR });
});

app.get("/api/photos", async (req, res) => {
  const entries = await fs.readdir(PHOTO_DIR, { withFileTypes: true });
  const photos = entries
    .filter(entry => entry.isFile() && PHOTO_NAME.test(entry.name))
    .map(entry => photoItem(entry.name));
  res.set("Cache-Control", "no-store").json({ photos });
});

let windowStart = 0;
let uploadCount = 0;
let saving = false;

app.post(
  "/api/photos",
  (req, res, next) => {
    if (!UPLOAD_CODE) return res.status(503).json({ error: "站长尚未开启上传" });
    if (req.get("X-Upload-Code") !== UPLOAD_CODE) {
      return res.status(401).json({ error: "邀请码不正确" });
    }
    if (!req.is(TYPES)) {
      return res.status(415).json({ error: "只支持 JPG、PNG、WebP" });
    }
    if (Date.now() - windowStart >= 60_000) {
      windowStart = Date.now();
      uploadCount = 0;
    }
    if (uploadCount >= 12) {
      return res.status(429).json({ error: "上传太频繁，请稍后再试" });
    }
    uploadCount++;
    next();
  },
  express.raw({ type: TYPES, limit: MAX_BYTES, inflate: false }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: "没有收到图片" });
    }
    if (saving) {
      return res.status(429).json({ error: "正在保存另一张照片，请稍后再试" });
    }
    saving = true;
    let temp;
    try {
      const files = await fs.readdir(PHOTO_DIR);
      if (files.filter(file => PHOTO_NAME.test(file)).length >= MAX_PHOTOS) {
        return res.status(409).json({ error: "相册已满，请联系站长" });
      }

      let jpeg;
      try {
        const image = sharp(req.body, { limitInputPixels: 25_000_000 });
        const meta = await image.metadata();
        if (!["jpeg", "png", "webp"].includes(meta.format)) {
          return res.status(415).json({ error: "图片格式不受支持" });
        }
        jpeg = await image.rotate()
          .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 85 })
          .toBuffer();
      } catch {
        return res.status(400).json({ error: "图片无法读取，或分辨率太大" });
      }

      const file = `${randomUUID()}.jpg`;
      temp = path.join(PHOTO_DIR, `${file}.tmp`);
      await fs.writeFile(temp, jpeg, { flag: "wx" });
      await fs.rename(temp, path.join(PHOTO_DIR, file));
      temp = null;
      res.status(201).json({ photo: photoItem(file) });
    } finally {
      if (temp) await fs.rm(temp, { force: true }).catch(console.error);
      saving = false;
    }
  }
);

const AADMIN_CODE = process.env.ADMIN_CODE || "";

app.delete("/api/photos/:file", async (req, res) => {
  if (!ADMIN_CODE){
    return res.status(503).json({ error: "站长尚未设置管理口令"});
  }
  if (req.get("X-Admin-Code") !== ADMIN_CODE){
    return res.status(401).json({ error: "管理口令不正确" });
  }
  const file = req.params.file;
  if (!PHOTO_NAME.test(file)){
    return res.status(400).json({ error: "照片文件名不正确"});
  }
  //重复删除同一种照片时，也返回成功。
  await fs.rm(path.join(PHOTO_DIR, file), { force: true });
  res.status(204).end();
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.status === 413) return res.status(413).json({ error: "单张照片不能超过 5 MB" });
  if (err.status === 415) return res.status(415).json({ error: "不支持这种上传格式" });
  if (err.status === 404) return res.sendStatus(404);
  console.error(err);
  res.status(500).json({ error: "服务器保存或读取失败" });
});

async function start() {
  await fs.mkdir(PHOTO_DIR, { recursive: true });
  app.listen(PORT, "0.0.0.0", () => {
    console.log(`网站已启动：http://localhost:${PORT}`);
    console.log(`照片目录：${PHOTO_DIR}`);
  });
}
start().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
