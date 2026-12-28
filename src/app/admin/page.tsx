import { systemAdminPageAllowed } from "@/application/project-access";
import { AdminProvider } from "@/features/admin/admin-provider";
import "./admin.css";
export const dynamic = "force-dynamic";
export default async function AdminPage() {
  if (!await systemAdminPageAllowed()) return <main><h1>Admins only</h1></main>;
  return <AdminProvider />;
}
