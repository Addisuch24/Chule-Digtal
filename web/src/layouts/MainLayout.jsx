import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import api from "../services/api";
import socket from "../services/socket";
import "./MainLayout.css";

const baseNavigation = [
  { to: "/dashboard", label: "Dashboard", marker: "01" },
  { to: "/customers", label: "Notes", marker: "02" },
  { to: "/orders", label: "Orders", marker: "03" },
  { to: "/finance", label: "Customer Balance", marker: "04" },
  { to: "/notifications", label: "Notifications", marker: "05" },
  { to: "/profile", label: "Profile", marker: "06" },
];

function MainLayout() {
  const navigate = useNavigate();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [user, setUser] = useState(() =>
    JSON.parse(localStorage.getItem("user") || "null")
  );
  const userName = user?.full_name || user?.username || "Family member";
  const isSuperAdmin = user?.account_role === "SUPER_ADMIN";

  const navigation = isSuperAdmin
    ? [
        ...baseNavigation,
        { to: "/accounts", label: "Account Management", marker: "07" },
      ]
    : baseNavigation;

  function handleLogout() {
    socket.disconnect();
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    navigate("/login", { replace: true });
  }

  useEffect(() => {
    let active = true;

    async function syncUser() {
      try {
        const res = await api.get("/auth/me");
        const liveUser = res.data?.data;
        if (active && liveUser) {
          setUser(liveUser);
          localStorage.setItem("user", JSON.stringify(liveUser));
        }
      } catch {
        // 401 handled globally by api interceptor
      }
    }

    syncUser();

    const handleSuspended = () => {
      socket.disconnect();
      localStorage.removeItem("token");
      localStorage.removeItem("user");
      navigate("/login", { replace: true });
    };

    socket.on("account:suspended", handleSuspended);
    window.addEventListener("chule:auth-invalidated", handleSuspended);
    return () => {
      active = false;
      socket.off("account:suspended", handleSuspended);
      window.removeEventListener("chule:auth-invalidated", handleSuspended);
    };
  }, [navigate]);

  return (
    <div className="layout">
      <button
        className="mobile-menu-button"
        type="button"
        aria-label="Open navigation"
        aria-expanded={mobileNavOpen}
        onClick={() => setMobileNavOpen(true)}
      >
        <span />
        <span />
        <span />
      </button>
      {mobileNavOpen && <button className="nav-scrim" type="button" aria-label="Close navigation" onClick={() => setMobileNavOpen(false)} />}
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <span className="brand-mark">CD</span>
          <div><strong>{userName}</strong></div>
        </div>
        <nav className="primary-nav" aria-label="Primary navigation">
          <span className="nav-label">Workspace</span>
          {navigation.map((item) => <NavLink key={item.to} to={item.to} onClick={() => setMobileNavOpen(false)}><span className="nav-marker">{item.marker}</span><span>{item.label}</span></NavLink>)}
        </nav>
        <div className="sidebar-footer"><p>Shared records, clearer days.</p><button className="logout-button" type="button" onClick={handleLogout}>Log out <span aria-hidden="true">-&gt;</span></button></div>
      </aside>
      <section className="main-section">
        <main className="main-content"><Outlet /></main>
      </section>
    </div>
  );
}

export default MainLayout;
