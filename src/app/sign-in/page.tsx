import "../admin/admin.css";
import { notFound } from "next/navigation";
import { safeReturnTo } from "@/config/return-to";
import { readSignInConfiguration } from "@/config/sign-in";
import { PRODUCT_NAME } from "@/shared/product-name";

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ returnTo?: string; error?: string }> }) {
  const { returnTo, error } = await searchParams;
  if (readSignInConfiguration().mode !== "entra") notFound();
  const query = new URLSearchParams({ returnTo: safeReturnTo(typeof returnTo === "string" ? returnTo : null) });
  return <main className="admin-screen">
    <section className="admin-panel">
      <h1>Sign in to {PRODUCT_NAME}</h1>
      {error === "provider" ? <p role="alert">Microsoft could not complete sign-in. Try again.</p> : null}
      <a className="tool-button" href={`/api/auth/sign-in?${query}`}>Sign in with Microsoft</a>
    </section>
  </main>;
}
