import { inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { companyLogoErrors, companyLogoMaxBytes, companyLogoMaxDimension, type CompanyLogoImage } from "@/contracts/company-logo";
import { ApplicationError } from "./errors";

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);

export function logoTooLarge() {
  return new ApplicationError({ code: "LOGO_TOO_LARGE", httpStatus: 413, message: companyLogoErrors.LOGO_TOO_LARGE });
}

type Raster = { width: number; height: number; data: Buffer };

function checkDimensions(width: number, height: number) {
  if (Math.min(width, height) < 1 || Math.max(width, height) > companyLogoMaxDimension) throw new Error("Invalid logo dimensions.");
}

function decodePng(input: Buffer): Raster {
  if (input.length < 33 || input.readUInt32BE(8) !== 13 || input.toString("ascii", 12, 16) !== "IHDR") throw new Error("Missing PNG header.");
  const width = input.readUInt32BE(16), height = input.readUInt32BE(20);
  checkDimensions(width, height);
  const chunks: Buffer[] = [];
  for (let offset = 8; offset + 12 <= input.length;) {
    const end = offset + 8 + input.readUInt32BE(offset);
    if (end + 4 > input.length) throw new Error("Truncated PNG chunk.");
    const type = input.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR" && offset !== 8) throw new Error("Duplicate PNG header.");
    if (type === "IEND") break;
    if (type === "IDAT") chunks.push(input.subarray(offset + 8, end));
    offset = end + 4;
  }
  // pngjs inflates interlaced input without an output cap. Check the stream
  // before decoding using the maximum 16-bit RGBA raster and seven pass filters.
  inflateSync(Buffer.concat(chunks), { maxOutputLength: width * height * 8 + height * 7 });
  return PNG.sync.read(input);
}

function scaleToFit(raster: Raster, limit: number): Raster {
  const ratio = Math.min(1, limit / Math.max(raster.width, raster.height));
  const width = Math.max(1, Math.round(raster.width * ratio));
  const height = Math.max(1, Math.round(raster.height * ratio));
  if (width === raster.width && height === raster.height) return raster;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (Math.floor(y * raster.height / height) * raster.width + Math.floor(x * raster.width / width)) * 4;
      raster.data.copy(data, (y * width + x) * 4, source, source + 4);
    }
  }
  return { width, height, data };
}

export function validateCompanyLogo(bytes: Uint8Array): CompanyLogoImage {
  if (bytes.byteLength > companyLogoMaxBytes) throw logoTooLarge();
  const input = Buffer.from(bytes);
  const format = input.subarray(0, pngSignature.length).equals(pngSignature) ? "png"
    : input.subarray(0, jpegSignature.length).equals(jpegSignature) ? "jpeg" : null;
  if (!format) throw new ApplicationError({ code: "LOGO_WRONG_TYPE", httpStatus: 415, message: companyLogoErrors.LOGO_WRONG_TYPE });
  try {
    const raster = format === "png" ? decodePng(input) : jpeg.decode(input, {
      formatAsRGBA: true, tolerantDecoding: false, maxResolutionInMP: companyLogoMaxDimension ** 2 / 1e6, maxMemoryUsageInMB: 96,
    });
    checkDimensions(raster.width, raster.height);
    // Pass only pixels and dimensions to the encoder, discarding metadata and trailing data.
    function encode({ data, width, height }: Raster) {
      if (format === "jpeg") return jpeg.encode({ data, width, height }, 90).data;
      const png = new PNG({ width, height });
      png.data = data;
      return PNG.sync.write(png);
    }
    let image = raster;
    let encoded = encode(image);
    if (encoded.byteLength > companyLogoMaxBytes) {
      image = scaleToFit(raster, 480);
      encoded = encode(image);
    }
    if (encoded.byteLength > companyLogoMaxBytes) throw new Error("Encoded logo exceeds the permitted size.");
    return { bytes: encoded, mimeType: `image/${format}`, width: image.width, height: image.height };
  } catch {
    throw new ApplicationError({ code: "LOGO_UNREADABLE", httpStatus: 422, message: companyLogoErrors.LOGO_UNREADABLE });
  }
}
