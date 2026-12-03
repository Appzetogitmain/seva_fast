import zlib from "zlib";
import axios from "axios";
import { getWhatsAppConfig } from "../../config/whatsapp.js";
import logger from "../../services/logger.js";

/**
 * Meta's Resumable Upload API.
 *
 * Submitting a template with an IMAGE header requires an example "header
 * handle" produced by this API — a plain image URL is rejected, which is
 * why the campaign_image template cannot be created without it.
 *
 * The handle is only used for Meta's review; the real image for each
 * campaign is passed at send time as a normal link parameter.
 */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

/**
 * Builds a valid solid-colour PNG in memory, so template submission needs
 * no checked-in binary asset and no outbound fetch. Only ever used as the
 * review sample for the image-header template.
 */
export function createSamplePng(width = 640, height = 360, rgb = [15, 23, 42]) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  // Each scanline is a filter byte (0 = none) followed by RGB triples.
  const stride = width * 3;
  const rawData = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    rawData[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const p = rowStart + 1 + x * 3;
      rawData[p] = rgb[0];
      rawData[p + 1] = rgb[1];
      rawData[p + 2] = rgb[2];
    }
  }

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(rawData)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Uploads bytes via the two-step resumable flow and returns the handle.
 * Step 1 opens a session against the APP id (not the WABA), step 2 sends
 * the bytes with an OAuth — not Bearer — authorization header, which is
 * the part Meta's docs are easy to miss.
 */
export async function uploadResumable(buffer, { fileType = "image/png", fileName = "sample.png" } = {}) {
  const config = getWhatsAppConfig();
  if (!config) throw new Error("WhatsApp is not configured");
  if (!config.appId) throw new Error("META_WA_APP_ID is required to upload a template sample image");

  const sessionResponse = await axios.post(
    `${config.baseUrl}/${config.appId}/uploads`,
    null,
    {
      timeout: config.timeoutMs,
      params: {
        file_name: fileName,
        file_length: buffer.length,
        file_type: fileType,
        access_token: config.accessToken,
      },
    },
  );

  const sessionId = sessionResponse.data?.id;
  if (!sessionId) throw new Error("Meta did not return an upload session id");

  const uploadResponse = await axios.post(`${config.baseUrl}/${sessionId}`, buffer, {
    timeout: Math.max(config.timeoutMs, 30000),
    maxBodyLength: Infinity,
    headers: {
      Authorization: `OAuth ${config.accessToken}`,
      file_offset: "0",
      "Content-Type": fileType,
    },
  });

  const handle = uploadResponse.data?.h;
  if (!handle) throw new Error("Meta did not return an upload handle");
  return handle;
}

/**
 * Resolves the header handle used when submitting an image-header template.
 * Prefers an explicitly configured handle, then a configured image URL, and
 * otherwise falls back to a generated placeholder.
 */
export async function getSampleHeaderHandle() {
  const configured = String(process.env.META_WA_TEMPLATE_SAMPLE_IMAGE_HANDLE || "").trim();
  if (configured) return configured;

  const sampleUrl = String(process.env.META_WA_TEMPLATE_SAMPLE_IMAGE_URL || "").trim();

  let buffer;
  let fileType = "image/png";

  if (sampleUrl) {
    const response = await axios.get(sampleUrl, { responseType: "arraybuffer", timeout: 20000 });
    buffer = Buffer.from(response.data);
    fileType = response.headers["content-type"] || "image/png";
  } else {
    buffer = createSamplePng();
    logger.info("Using a generated placeholder image for the WhatsApp image-header template sample");
  }

  return uploadResumable(buffer, { fileType });
}

export default { createSamplePng, uploadResumable, getSampleHeaderHandle };
