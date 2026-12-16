import { describe, it } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";

const webRoot = path.resolve(import.meta.dirname, "..");

describe("Web Invitation Registration & Super Admin Account Management Structure", () => {
  it("configures no-referrer meta tag in index.html to protect invitation tokens", () => {
    const html = fs.readFileSync(path.join(webRoot, "index.html"), "utf8");
    assert.ok(
      html.includes('name="referrer"') && html.includes('content="no-referrer"'),
      "index.html must enforce no-referrer policy"
    );
  });

  it("wires /register and SuperAdminRoute-guarded /accounts in App.jsx", () => {
    const appSource = fs.readFileSync(path.join(webRoot, "src/App.jsx"), "utf8");
    assert.ok(appSource.includes('path="/register"'));
    assert.ok(appSource.includes("<SuperAdminRoute />"));
    assert.ok(appSource.includes('path="/accounts"'));
  });

  it("gates Account Management navigation exclusively to SUPER_ADMIN in MainLayout.jsx", () => {
    const layoutSource = fs.readFileSync(
      path.join(webRoot, "src/layouts/MainLayout.jsx"),
      "utf8"
    );
    assert.ok(layoutSource.includes('account_role === "SUPER_ADMIN"'));
    assert.ok(layoutSource.includes('to: "/accounts"'));
    assert.ok(layoutSource.includes('account:suspended'));
  });

  it("implements two-step invitation validation and locked email in Login.jsx", () => {
    const loginSource = fs.readFileSync(
      path.join(webRoot, "src/pages/Login.jsx"),
      "utf8"
    );
    assert.ok(loginSource.includes("/auth/invitations/validate"));
    assert.ok(loginSource.includes('id="invitationLink"'));
    assert.ok(loginSource.includes("validatedInvitation"));
    assert.ok(loginSource.includes("window.history.replaceState"));
    assert.ok(loginSource.includes("readOnly") && loginSource.includes("disabled"));
  });

  it("does not clear session on public auth 401 responses in api.js", () => {
    const apiSource = fs.readFileSync(
      path.join(webRoot, "src/services/api.js"),
      "utf8"
    );
    assert.ok(apiSource.includes("/auth/invitations/validate"));
    assert.ok(apiSource.includes("isPublicAuthRequest"));
  });

  it("handles loading, error, empty, and success states plus responsive styles in AccountManagement", () => {
    const pageSource = fs.readFileSync(
      path.join(webRoot, "src/pages/AccountManagement.jsx"),
      "utf8"
    );
    const cssSource = fs.readFileSync(
      path.join(webRoot, "src/pages/AccountManagement.css"),
      "utf8"
    );
    assert.ok(pageSource.includes("Loading invitations..."));
    assert.ok(pageSource.includes("Loading members..."));
    assert.ok(pageSource.includes("Loading account activity..."));
    assert.ok(pageSource.includes("No invitations found."));
    assert.ok(pageSource.includes('role="alert"'));
    assert.ok(pageSource.includes('role="status"'));
    assert.ok(cssSource.includes("@media (max-width: 640px)"));
    assert.ok(cssSource.includes("min(100%, 300px)"));
  });

  it("verifies live role via /auth/me in SuperAdminRoute.jsx", () => {
    const routeSource = fs.readFileSync(
      path.join(webRoot, "src/components/SuperAdminRoute.jsx"),
      "utf8"
    );
    assert.ok(routeSource.includes('api.get("/auth/me")'));
    assert.ok(routeSource.includes('account_role === "SUPER_ADMIN"'));
  });

  it("implements gated permanent account deletion UI with exact username confirmation in AccountManagement", () => {
    const pageSource = fs.readFileSync(
      path.join(webRoot, "src/pages/AccountManagement.jsx"),
      "utf8"
    );
    assert.ok(pageSource.includes("isEligibleForDeletion"));
    assert.ok(pageSource.includes('member.account_role !== "NORMAL_MEMBER"'));
    assert.ok(pageSource.includes("Delete Account"));
    assert.ok(pageSource.includes('role="dialog"'));
    assert.ok(pageSource.includes("confirmDeleteUsername"));
    assert.ok(pageSource.includes("deleteConfirmUsername.trim() !== deleteTarget.username"));
    assert.ok(pageSource.includes("/account-management/members/"));
    assert.ok(pageSource.includes("Historical business records"));
  });
});
