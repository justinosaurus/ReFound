const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const multer = require("multer");

const uploadsDirectory = path.join(__dirname, "..", "..", "uploads");
const photoExtensions = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function invalid(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

const photoUpload = multer({
  storage: multer.diskStorage({
    destination(_req, _file, callback) {
      fs.mkdir(uploadsDirectory, { recursive: true }).then(
        () => callback(null, uploadsDirectory),
        callback,
      );
    },
    filename(_req, file, callback) {
      callback(null, `${crypto.randomBytes(16).toString("hex")}${photoExtensions[file.mimetype]}`);
    },
  }),
  limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 20, parts: 21, fieldSize: 4000 },
  fileFilter(_req, file, callback) {
    if (!photoExtensions[file.mimetype]) {
      return callback(invalid("Choose a JPG, PNG, or WebP photo."));
    }
    callback(null, true);
  },
});

async function validPhoto(file) {
  const header = await fs.readFile(file.path);
  if (file.mimetype === "image/jpeg") {
    return header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  }
  if (file.mimetype === "image/png") {
    return header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  return file.mimetype === "image/webp" &&
    header.toString("ascii", 0, 4) === "RIFF" &&
    header.toString("ascii", 8, 12) === "WEBP";
}

module.exports = { photoUpload, uploadsDirectory, validPhoto };
