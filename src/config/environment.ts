import { z } from "zod";
import { readAllowedHosts } from "./request-host";
import { readSignInConfiguration } from "./sign-in";

const optionalPostgresUrl = z
  .string()
  .trim()
  .url()
  .refine(
    (value) => value.startsWith("postgresql://") || value.startsWith("postgres://"),
    "must use the postgres:// or postgresql:// scheme",
  )
  .optional();

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: optionalPostgresUrl,
  SCOPESIGMA_ALLOWED_HOSTS: z.string().optional().superRefine((value, context) => {
    try { readAllowedHosts(value); }
    catch { context.addIssue({ code: "custom", message: "Invalid SCOPESIGMA_ALLOWED_HOSTS configuration." }); }
  }),
});

const databaseEnvironmentSchema = environmentSchema.extend({
  DATABASE_URL: optionalPostgresUrl.unwrap(),
});

export type Environment = z.infer<typeof environmentSchema>;
export type DatabaseEnvironment = z.infer<typeof databaseEnvironmentSchema>;

function formatEnvironmentError(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
    .join("; ");
}

export function readEnvironment(
  source: Record<string, string | undefined> = process.env,
): Environment {
  const result = environmentSchema.safeParse(source);

  if (!result.success) {
    throw new Error(`Invalid environment configuration: ${formatEnvironmentError(result.error)}`);
  }

  readSignInConfiguration(source);
  return result.data;
}

export function readDatabaseEnvironment(
  source: Record<string, string | undefined> = process.env,
): DatabaseEnvironment {
  const result = databaseEnvironmentSchema.safeParse(source);

  if (!result.success) {
    throw new Error(`Invalid database configuration: ${formatEnvironmentError(result.error)}`);
  }

  return result.data;
}
