export const companyLogoMaxMb = 1;
export const companyLogoMaxBytes = companyLogoMaxMb * 1024 * 1024;
export const companyLogoMaxDimension = 4096;

export const companyLogoErrors = {
  LOGO_WRONG_TYPE: "This file is not a PNG or JPEG image. Choose a .png or .jpg file.",
  LOGO_TOO_LARGE: `This file is larger than ${companyLogoMaxMb} MB. Make it smaller and try again.`,
  LOGO_UNREADABLE: "This image could not be read. Choose another PNG or JPEG file.",
  ACTOR_REQUIRED: "Enter Your name before changing the logo.",
} as const;

export interface CompanyLogoImage {
  mimeType: "image/png" | "image/jpeg";
  width: number;
  height: number;
  bytes: Uint8Array;
}

export interface CompanyLogoMetadata extends Omit<CompanyLogoImage, "bytes"> {
  id: string;
  size: number;
  uploadedAt: string;
  uploadedBy: string;
}
