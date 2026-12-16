import { useEffect, useState } from "react";
import { Navigate, Outlet } from "react-router-dom";
import api from "../services/api";

function SuperAdminRoute() {
  const token = localStorage.getItem("token");
  const cachedUser = JSON.parse(localStorage.getItem("user") || "null");
  const [checking, setChecking] = useState(Boolean(token));
  const [isSuperAdmin, setIsSuperAdmin] = useState(
    cachedUser?.account_role === "SUPER_ADMIN"
  );

  useEffect(() => {
    let active = true;

    async function verifyRole() {
      if (!token) {
        if (active) setChecking(false);
        return;
      }

      try {
        const res = await api.get("/auth/me");
        const liveUser = res.data?.data;
        if (liveUser) {
          localStorage.setItem("user", JSON.stringify(liveUser));
          if (active) {
            setIsSuperAdmin(liveUser.account_role === "SUPER_ADMIN");
          }
        } else if (active) {
          setIsSuperAdmin(false);
        }
      } catch {
        if (active) {
          setIsSuperAdmin(false);
        }
      } finally {
        if (active) setChecking(false);
      }
    }

    verifyRole();
    return () => {
      active = false;
    };
  }, [token]);

  if (!token) {
    return <Navigate to="/login" replace />;
  }

  if (checking) {
    return null;
  }

  if (!isSuperAdmin) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Outlet />;
}

export default SuperAdminRoute;
