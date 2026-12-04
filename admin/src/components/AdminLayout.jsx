import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Auth } from "../api.js";
import ThemeToggle from "./ThemeToggle.jsx";

const NAV = [
  { to: "/", label: "نمای کلی", end: true },
  { to: "/publishers", label: "ناشران" },
  { to: "/files", label: "فایل‌ها" },
  { to: "/users", label: "کاربران" },
  { to: "/roles", label: "نقش‌ها" },
];

function initialOf(name) {
  if (!name) return "?";
  return String(name).trim().charAt(0).toUpperCase() || "?";
}

export default function AdminLayout({ user, onLogout }) {
  const location = useLocation();

  async function logout() {
    await Auth.logout().catch(() => {});
    onLogout();
  }

  function linkActive(to, isActive, end) {
    if (to === "/" && end) {
      return location.pathname === "/";
    }
    if (
      to === "/publishers" &&
      (location.pathname.startsWith("/listen/") ||
        (location.pathname.startsWith("/publishers/") &&
          location.pathname !== "/publishers"))
    ) {
      return true;
    }
    return isActive;
  }

  return (
    <div className="admin-shell">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <p className="brand brand-mark">پژواک</p>
          <p className="muted small">پنل مدیریت</p>
        </div>

        <nav className="sidebar-nav">
          {NAV.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={Boolean(item.end)}
              className={({ isActive }) =>
                `sidebar-link${linkActive(item.to, isActive, item.end) ? " active" : ""}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-user-card">
            <div className="sidebar-avatar" aria-hidden>
              {initialOf(user.username)}
            </div>
            <div className="sidebar-user-meta">
              <p className="sidebar-user">{user.username}</p>
              <p className="muted small">مدیر سیستم</p>
            </div>
          </div>
          <div className="sidebar-actions">
            <ThemeToggle />
            <button type="button" className="ghost" onClick={logout}>
              خروج
            </button>
          </div>
        </div>
      </aside>

      <div className="admin-main">
        <Outlet />
      </div>
    </div>
  );
}
