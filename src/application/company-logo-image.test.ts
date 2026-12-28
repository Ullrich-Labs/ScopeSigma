import jpeg from "jpeg-js";
import { describe, expect, it } from "vitest";
import { companyLogoMaxBytes } from "@/contracts/company-logo";
import { validateCompanyLogo } from "./company-logo-image";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4rG8BAALjASvrhNw2AAAAAElFTkSuQmCC", "base64");

describe("company logo validation", () => {
  it("decodes PNG by content and reports its dimensions", () => {
    expect(validateCompanyLogo(png)).toMatchObject({ mimeType: "image/png", width: 1, height: 1 });
  });

  it("decodes JPEG and strips trailing data", () => {
    const image = jpeg.encode({ width: 20, height: 5, data: Buffer.alloc(400, 255) }, 80).data;
    const payload = Buffer.from("trailing non-image content");
    const logo = validateCompanyLogo(Buffer.concat([image, payload]));
    expect(logo).toMatchObject({ mimeType: "image/jpeg", width: 20, height: 5 });
    expect(Buffer.from(logo.bytes).includes(payload)).toBe(false);
  });

  it.each(["<svg xmlns='http://www.w3.org/2000/svg'/>", "a text file renamed .png"])("refuses unsupported image data: %s", text => {
    expect(() => validateCompanyLogo(Buffer.from(text))).toThrow(expect.objectContaining({ code: "LOGO_WRONG_TYPE" }));
  });

  it("refuses a truncated PNG, even with valid magic bytes and dimensions", () => {
    expect(() => validateCompanyLogo(png.subarray(0, 33))).toThrow(expect.objectContaining({ code: "LOGO_UNREADABLE" }));
  });

  it("refuses data above the upload limit", () => {
    expect(() => validateCompanyLogo(Buffer.alloc(companyLogoMaxBytes + 1))).toThrow(expect.objectContaining({ code: "LOGO_TOO_LARGE" }));
  });
});
