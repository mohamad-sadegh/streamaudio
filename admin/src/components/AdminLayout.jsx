import { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Auth } from "../api.js";
import ThemeToggle from "./ThemeToggle.jsx";

const NAV = [
  { to: "/", label: "نمای کلی", end: true },
  { to: "/publishers", label: "ناشران" },
  { to: "/stt", label: "گفتار به متن" },
];

const ACCESS_NAV = [
  { to: "/users", label: "کاربران" },
  { to: "/roles", label: "نقش‌ها" },
];

function initialOf(name) {
  if (!name) return "?";
  return String(name).trim().charAt(0).toUpperCase() || "?";
}

function roleLabel(user) {
  if (user?.role === "admin" || !user?.role) return "مدیر سیستم";
  return String(user.role);
}

export default function AdminLayout({ user, onLogout }) {
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const menuRef = useRef(null);
  const accessRef = useRef(null);

  const accessActive = ACCESS_NAV.some((item) =>
    location.pathname.startsWith(item.to)
  );

  useEffect(() => {
    if (!menuOpen && !accessOpen) return undefined;

    function onPointerDown(event) {
      if (menuRef.current && !menuRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
      if (accessRef.current && !accessRef.current.contains(event.target)) {
        setAccessOpen(false);
      }
    }

    function onKeyDown(event) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        setAccessOpen(false);
      }
    }

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, accessOpen]);

  useEffect(() => {
    setAccessOpen(false);
  }, [location.pathname]);

  async function logout() {
    setMenuOpen(false);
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
      <header className="navbar">
        <div className="navbar-start">
          <div className="navbar-brand">
            <p className="brand brand-mark">پژواک</p>
          </div>

          <nav className="navbar-nav" aria-label="منوی اصلی">
            {NAV.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={Boolean(item.end)}
                className={({ isActive }) =>
                  `navbar-link${linkActive(item.to, isActive, item.end) ? " active" : ""}`
                }
              >
                {item.label}
              </NavLink>
            ))}

            <div className="navbar-access" ref={accessRef}>
              <button
                type="button"
                className={`navbar-link navbar-access-trigger${accessActive || accessOpen ? " active" : ""}`}
                aria-expanded={accessOpen}
                aria-haspopup="menu"
                onClick={() => {
                  setAccessOpen((open) => !open);
                  setMenuOpen(false);
                }}
              >
                دسترسی‌ها
                <span className="navbar-caret" aria-hidden>
                  ▾
                </span>
              </button>

              {accessOpen ? (
                <div className="navbar-dropdown navbar-access-dropdown" role="menu">
                  {ACCESS_NAV.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      role="menuitem"
                      className={({ isActive }) =>
                        `navbar-dropdown-item navbar-dropdown-link${isActive ? " active" : ""}`
                      }
                      onClick={() => setAccessOpen(false)}
                    >
                      {item.label}
                    </NavLink>
                  ))}
                </div>
              ) : null}
            </div>
          </nav>
        </div>

        <div className="navbar-end">
          <ThemeToggle className="navbar-theme" iconOnly />

          <div className="navbar-admin" ref={menuRef}>
            <button
              type="button"
              className="navbar-admin-trigger"
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              onClick={() => {
                setMenuOpen((open) => !open);
                setAccessOpen(false);
              }}
            >
              <span className="navbar-avatar" aria-hidden>
                {initialOf(user.username)}
              </span>
              <span className="navbar-admin-label">مدیر</span>
              <span className="navbar-caret" aria-hidden>
                ▾
              </span>
            </button>

            {menuOpen ? (
              <div className="navbar-dropdown" role="menu">
                <div className="navbar-dropdown-meta">
                  <p className="navbar-dropdown-name">{user.username}</p>
                  <p className="navbar-dropdown-role">{roleLabel(user)}</p>
                </div>
                <button
                  type="button"
                  className="navbar-dropdown-item"
                  role="menuitem"
                  onClick={logout}
                >
                  خروج
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div className="admin-main">
        <Outlet />
      </div>
    </div>
  );
}
