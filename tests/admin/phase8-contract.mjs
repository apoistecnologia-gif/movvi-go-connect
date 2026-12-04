import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const read = (path) => readFileSync(path, "utf8");
const includes = (source, needle, label) => assert.ok(source.includes(needle), `${label}: missing ${needle}`);
const excludes = (source, needle, label) => assert.ok(!source.includes(needle), `${label}: forbidden ${needle}`);

const baselineAdmin = read("supabase/baseline/011_admin_control_plane.sql");
const baselineStaff = read("supabase/baseline/012_admin_staff_provisioning.sql");
const baselineFinance = read("supabase/baseline/013_admin_finance.sql");
const baselineSettings = read("supabase/baseline/014_admin_settings.sql");
const baselineNotifications = read("supabase/baseline/015_admin_notifications.sql");
const seed = read("supabase/baseline/004_storage_triggers_seed.sql");
const access = read("src/lib/adminAccess.ts");
const controlPlane = read("src/lib/adminControlPlane.ts");
const finance = read("src/lib/adminFinance.ts");
const settings = read("src/lib/adminSettings.ts");
const notificationFns = read("src/lib/adminNotifications.functions.ts");
const driverDocs = read("src/lib/driverDocs.functions.ts");
const adminVisual = read("src/lib/adminVisual.ts");
const layout = read("src/components/admin/AdminLayout.tsx");
const sidebar = read("src/components/admin/AdminSidebar.tsx");
const login = read("src/routes/admin.login.tsx");
const dashboard = read("src/routes/admin.dashboard.tsx");
const driversRoute = read("src/routes/admin.motoristas.tsx");
const passengersRoute = read("src/routes/admin.passageiros.tsx");
const ridesRoute = read("src/routes/admin.corridas.tsx");
const subscriptionsRoute = read("src/routes/admin.assinaturas.tsx");
const driverFinanceRoute = read("src/routes/admin.financeiro-motoristas.tsx");
const analyticsRoute = read("src/routes/admin.analytics.tsx");
const reportsRoute = read("src/routes/admin.relatorios.tsx");
const operationsRoute = read("src/routes/admin.operacoes.tsx");
const liveMapRoute = read("src/routes/admin.mapa.tsx");
const couponsRoute = read("src/routes/admin.cupons.tsx");
const financeRoute = read("src/routes/admin.financeiro.tsx");
const paymentsRoute = read("src/routes/admin.pagamentos.tsx");
const settingsRoute = read("src/routes/admin.configuracoes.tsx");
const backupsRoute = read("src/routes/admin.backups.tsx");
const notificationsRoute = read("src/routes/admin.notificacoes.tsx");
const theme = read("src/apois-admin-theme.css");

// RBAC must be server-authoritative and distinct from mobility user_roles.
includes(seed, "('administrator','admin.access')", "Admin access seed");
includes(seed, "('administrator','audit.read')", "Admin audit permission");
includes(baselineAdmin, "private.has_permission('admin.access')", "Admin authorization");
includes(baselineAdmin, "admin_has_permission", "Granular permission check");
includes(baselineAdmin, "admin_get_access_context", "Admin access context");
includes(access, 'rpc("admin_is_authorized")', "Frontend authorization handshake");
includes(access, '.from("profiles")', "Canonical staff profile");
includes(access, '.from("role_permissions")', "Role permission resolution");
excludes(access, 'from("user_roles")', "Admin/mobility identity separation");

// Critical mutations are audited inside server-side RPCs.
for (const rpc of [
  "admin_set_driver_approval",
  "admin_set_driver_suspension",
  "admin_set_passenger_status",
  "admin_set_staff_profile",
  "admin_update_ride_category",
  "admin_upsert_tariff_rule",
  "admin_update_sos_alert",
  "admin_update_support_ticket",
]) includes(baselineAdmin, rpc, `Admin control plane ${rpc}`);
includes(baselineAdmin, "private.admin_audit", "Atomic admin audit primitive");
includes(baselineStaff, "admin_provision_staff", "Explicit staff provisioning");

// Driver KYC reads are permission-gated before service-role signed URLs are created.
includes(driverDocs, '"drivers.read"', "Driver document permission");
includes(driverDocs, 'rpc(', "Driver document RPC permission check");
excludes(driverDocs, '.from("user_roles")', "Legacy driver-document admin check");
includes(driversRoute, "setAdminDriverApproval", "Canonical driver moderation");
includes(driversRoute, "getDriverDocumentUrls", "Private document access");
excludes(driversRoute, "approve-driver-and-create-mercadopago-subscription", "Approval/payment coupling");
excludes(driversRoute, '.from("subscriptions")', "Legacy subscription table in driver moderation");

// Passenger moderation must be canonical and operational delete must not masquerade as Auth deletion.
includes(passengersRoute, 'from("user_roles")', "Passenger-role resolution");
includes(passengersRoute, "setAdminPassengerStatus", "Canonical passenger moderation");
includes(passengersRoute, "soft delete operacional", "Operational deletion disclosure");
excludes(passengersRoute, 'from("ride_ratings")', "Legacy passenger rating table");
excludes(passengersRoute, 'from("incident_reports")', "Legacy incident table");
excludes(passengersRoute, 'from("support_tickets")', "Legacy support table");

// Rides are read from the single canonical entity; state mutations stay backend-authoritative.
includes(ridesRoute, 'from("rides")', "Canonical rides source");
includes(ridesRoute, "backend autoritativo", "Authoritative ride lifecycle disclosure");
excludes(ridesRoute, 'from("incident_reports")', "Parallel incident model in rides");
excludes(ridesRoute, 'from("support_tickets")', "Parallel support model in rides");

// Dashboard/finance must use canonical metrics and settlements, never label a ride-price sum as platform revenue.
includes(controlPlane, 'rpc<AdminDashboardMetrics>("admin_get_dashboard_metrics")', "Canonical dashboard metrics");
includes(dashboard, "getAdminDashboardMetrics", "Dashboard metrics client");
includes(baselineFinance, "admin_get_finance_summary", "Canonical finance summary");
includes(baselineFinance, "ride_settlements", "Settlement-backed finance");
includes(baselineFinance, "driver_withdrawals", "Payout-backed finance");
includes(finance, 'rpc("admin_get_finance_summary"', "Finance RPC client");
includes(financeRoute, "ride_settlements + ledgers + driver_withdrawals", "Finance source-of-truth disclosure");
excludes(financeRoute, '.from("rides")', "Admin finance ride arithmetic");
includes(driverFinanceRoute, 'from("driver_wallets")', "Canonical driver wallet");
includes(driverFinanceRoute, 'from("driver_withdrawals")', "Canonical driver withdrawals");
excludes(driverFinanceRoute, "driver_payment_events", "Legacy driver payment event model");

// Subscription/admin commercial surfaces cannot manufacture parallel payment truth.
includes(subscriptionsRoute, "drivers.subscription_status", "Canonical subscription-state disclosure");
includes(subscriptionsRoute, "getAdminSettings", "Subscription price through allowlisted settings RPC");
excludes(subscriptionsRoute, 'from("app_settings")', "Direct subscription settings read");
excludes(subscriptionsRoute, 'from("subscriptions")', "Legacy subscriptions table");
excludes(subscriptionsRoute, 'from("subscription_plans")', "Legacy subscription plans");
includes(couponsRoute, "Cupons permanecem desativados", "Truthful coupon state");
excludes(couponsRoute, 'from("coupons")', "Legacy coupon table");

// Analytics and reports derive from canonical entities and respect per-dataset permissions.
includes(analyticsRoute, "getAdminDashboardMetrics", "Canonical analytics metrics");
includes(analyticsRoute, "getAdminFinanceSummary", "Canonical analytics finance");
includes(analyticsRoute, 'permissions.includes("finance.read")', "Analytics finance RBAC");
excludes(analyticsRoute, "admin_analytics_", "Legacy analytics RPC family");
includes(reportsRoute, 'from("ride_settlements")', "Canonical settlement report");
includes(reportsRoute, 'from("passenger_support_tickets")', "Canonical support report");
includes(reportsRoute, "report.permission", "Report dataset RBAC");
includes(reportsRoute, "access?.permissions", "Report permission context");
excludes(reportsRoute, 'from("subscriptions")', "Legacy subscriptions report");

// Operations readers may inspect the control center but mutations require operations.manage.
includes(operationsRoute, 'hasAdminPermission(access,"operations.manage")', "Operations mutation RBAC");
includes(operationsRoute, "if (!canRead||!canManage)", "SOS permission guard");
includes(operationsRoute, "Somente leitura", "Operations read-only state");
includes(operationsRoute, "updateAdminSosAlert", "Canonical SOS mutation");

// Payment-provider UI reports backend truth and never edits gateway credentials in the browser.
includes(paymentsRoute, "getAdminFinanceSummary", "Payment provider source-of-truth");
includes(paymentsRoute, "electronic_payment_provider", "Electronic provider state");
includes(paymentsRoute, "payout_provider", "Payout provider state");
excludes(paymentsRoute, 'from("payment_gateways")', "Legacy gateway table as payment truth");
excludes(paymentsRoute, "api_key_secret_name", "Browser-editable API secret reference");
excludes(paymentsRoute, "pix_key", "Browser-editable PIX key");

// Settings are allowlisted and audited server-side. Secrets are not browser-readable/editable.
includes(baselineSettings, "admin_get_settings", "Allowlisted settings reader");
includes(baselineSettings, "admin_update_setting", "Audited settings RPC");
includes(baselineSettings, "settings.manage", "Settings permission");
includes(baselineSettings, "setting_not_admin_editable", "Settings mutation allowlist");
includes(baselineSettings, "private.admin_audit", "Settings audit");
includes(settings, 'rpc("admin_get_settings"', "Settings read client");
includes(settingsRoute, "getAdminSettings", "Settings route server reader");
includes(settingsRoute, 'rpc("admin_update_setting"', "Settings mutation client");
excludes(settingsRoute, 'from("app_settings")', "Direct browser settings read");
excludes(settingsRoute, '.upsert(', "Direct browser settings upsert");
excludes(settingsRoute, "google.maps_browser_key_name", "Browser-editable Google secret reference");
excludes(settingsRoute, "firebase.project_id", "Browser-editable Firebase configuration");

// Notification broadcasts must use canonical profile IDs and real FCM delivery logs.
includes(notificationFns, '"notifications.send"', "Notification permission");
includes(notificationFns, 'functions.invoke("send-ride-push"', "Canonical FCM handoff");
includes(notificationFns, 'event: "admin.broadcast"', "Admin broadcast event");
includes(notificationFns, '.from("notification_logs")', "Canonical delivery history");
excludes(notificationFns, 'rpc("has_role"', "Legacy mobility-role Admin check");
excludes(notificationFns, '.from("notifications_broadcast")', "Fake broadcast history table");
includes(baselineNotifications, "notification_logs_admin_read", "Admin notification log RLS");
includes(notificationsRoute, "push aceito pelo Firebase", "Truthful delivery label");
excludes(notificationsRoute, "notifications_broadcast", "Legacy broadcast history UI");

// A CSV download is not represented as a database backup or restore operation.
includes(backupsRoute, "Backup de banco não é CSV do navegador", "Backup truthfulness");
excludes(backupsRoute, '.from("backups")', "Fake backup ledger");
excludes(backupsRoute, "downloadCsv", "Fake browser database backup");

// Navigation is permission-filtered, not merely hidden by hardcoded role names.
includes(sidebar, "permission: \"drivers.read\"", "Driver nav permission");
includes(sidebar, "permissionSet.has(item.permission)", "Permission filtered navigation");
includes(sidebar, "APOIS", "APOIS Admin brand");

// Current HML red brand and own-map migration; legacy non-admin consumers unchanged.
includes(layout, 'import "@/apois-admin-theme.css"', "Admin theme import");
includes(layout, "apois-admin-theme", "Admin theme scope");
includes(login, "apois-admin-theme", "Admin login theme scope");
includes(theme, "--primary:", "Admin semantic primary");
excludes(theme, "#8DD92B", "Legacy MOVVI green in Admin theme");
includes(adminVisual, '#E51B23', "Literal Admin red token for remaining legacy consumers");
for(const source of [dashboard,liveMapRoute,operationsRoute]){
 includes(source,"AdminOwnMap","Own admin map renderer");
 excludes(source,"MovviMap","No legacy fallback on migrated admin route");
 excludes(source,"@react-google-maps","No Google map import on migrated admin route");
}
includes(sidebar,'to: "/admin/mapa", label: "Mapa ao vivo", icon: MapPin, permission: "operations.read"',"Map route keeps existing operations read permission");
excludes(dashboard, "greenPrimary", "Legacy green dashboard marker");
excludes(liveMapRoute, "greenPrimary", "Legacy green live-map marker");
excludes(operationsRoute, "greenPrimary", "Legacy green operations marker");

console.log("APOIS_ADMIN_PHASE8_CONTRACT_OK");
