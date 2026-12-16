import { useEffect, useState } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import api from "../services/api";
import { connectSocket } from "../services/socket";
import "../layouts/MainLayout.css";

function Login({ initialMode = "login" }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [mode, setMode] = useState(initialMode); // 'login' | 'register'

  // Invitation validation state (Step 1 of registration)
  const [invitationLink, setInvitationLink] = useState("");
  const [validatedInvitation, setValidatedInvitation] = useState(null);
  const [validatingInvite, setValidatingInvite] = useState(false);

  // Registration 5-field state (Step 2 of registration)
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  async function validateInviteToken(rawInput) {
    const trimmed = (rawInput || "").trim();
    if (!trimmed) {
      setError("Please paste the invitation link received from the Super Admin.");
      return;
    }

    setError("");
    setSuccessMessage("");
    setValidatingInvite(true);

    try {
      const response = await api.post("/auth/invitations/validate", {
        invitationLink: trimmed,
      });
      const inviteData = response.data?.data;
      if (!inviteData?.valid || !inviteData?.email) {
        throw new Error("Invitation could not be verified.");
      }
      setValidatedInvitation(inviteData);
      setEmail(inviteData.email);
    } catch (requestError) {
      setValidatedInvitation(null);
      setError(
        requestError.response?.data?.message ||
          "This invitation link is invalid, expired, or revoked."
      );
    } finally {
      setValidatingInvite(false);
    }
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const inviteParam = params.get("invite") || params.get("token");
    const modeParam = params.get("mode");

    if (location.pathname === "/register" || modeParam === "register" || inviteParam) {
      setMode("register");
    }

    if (inviteParam) {
      setInvitationLink(inviteParam);
      // Immediately strip token from address bar/history to reduce referrer/history exposure
      window.history.replaceState({}, "", location.pathname);
      validateInviteToken(inviteParam);
    }
  }, [location.pathname, location.search]);

  function switchMode(newMode) {
    setMode(newMode);
    setError("");
    setSuccessMessage("");
    if (newMode === "login") {
      setValidatedInvitation(null);
      setInvitationLink("");
      setEmail("");
    }
  }

  function resetInvitationStep() {
    setValidatedInvitation(null);
    setEmail("");
    setError("");
    setSuccessMessage("");
  }

  async function handleInvitationContinue(event) {
    event.preventDefault();
    await validateInviteToken(invitationLink);
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    setSuccessMessage("");

    if (mode === "login") {
      if (!username.trim() || !password) {
        setError("Enter your username and password to continue.");
        return;
      }
      setLoading(true);
      try {
        const response = await api.post("/auth/login", {
          username: username.trim(),
          password,
        });
        const loginData = response.data?.data;
        if (!loginData?.token) {
          throw new Error("Login succeeded but no authentication token was returned.");
        }
        localStorage.setItem("token", loginData.token);
        if (loginData.user) {
          localStorage.setItem("user", JSON.stringify(loginData.user));
        }
        connectSocket();
        const destination = location.state?.from?.pathname
          ? `${location.state.from.pathname}${location.state.from.search || ""}`
          : "/dashboard";
        navigate(destination, { replace: true });
      } catch (requestError) {
        console.error("Login error:", requestError);
        setError(
          requestError.response?.data?.message ||
            "Login failed. Check your username and password."
        );
      } finally {
        setLoading(false);
      }
    } else {
      if (!validatedInvitation) {
        await validateInviteToken(invitationLink);
        return;
      }

      // 5-field registration validation
      const trimmedName = fullName.trim();
      const trimmedPhone = phone.trim();
      const trimmedEmail = (validatedInvitation.email || email).trim();
      const trimmedUsername = username.trim();

      if (!trimmedName) {
        setError("Name is required.");
        return;
      }

      if (!trimmedEmail) {
        setError("Google account email is required.");
        return;
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(trimmedEmail)) {
        setError("Please enter a valid Google account email address.");
        return;
      }

      if (!trimmedUsername) {
        setError("Username is required.");
        return;
      }

      if (!password || password.length < 4) {
        setError("Password must be at least 4 characters long.");
        return;
      }

      setLoading(true);
      try {
        const response = await api.post("/auth/register", {
          invitationLink: invitationLink.trim(),
          fullName: trimmedName,
          phone: trimmedPhone || null,
          email: trimmedEmail,
          googleAccount: trimmedEmail,
          username: trimmedUsername,
          password,
        });

        const registerData = response.data?.data;
        if (registerData?.token) {
          localStorage.setItem("token", registerData.token);
          if (registerData.user) {
            localStorage.setItem("user", JSON.stringify(registerData.user));
          }
          connectSocket();
          navigate("/dashboard", { replace: true });
        } else {
          setSuccessMessage("Account registered successfully! Please sign in with your username and password.");
          setFullName("");
          setPhone("");
          setPassword("");
          switchMode("login");
        }
      } catch (requestError) {
        console.error("Registration error:", requestError);
        setError(
          requestError.response?.data?.message ||
            "Registration failed. Please check your invitation link or choose another username."
        );
      } finally {
        setLoading(false);
      }
    }
  }

  return (
    <main className="login-page">
      <section className="login-intro">
        <div className="login-brand">
          <span className="brand-mark">CD</span>
          <strong>Chule Digital</strong>
        </div>
        <div className="login-copy">
          <p lang="en">Manage your business together.</p>
          <p lang="am">ንግድዎን በአንድነት ያስተዳድሩ።</p>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <div className="login-card-header">
            <button
              type="button"
              className="login-register-button"
              onClick={() => switchMode(mode === "login" ? "register" : "login")}
            >
              {mode === "login" ? "Register Account" : "Back to Sign In"}
            </button>
          </div>

          {successMessage && (
            <div className="alert alert-success" role="status">
              {successMessage}
            </div>
          )}
          {error && (
            <div className="alert alert-error" role="alert">
              {error}
            </div>
          )}

          {mode === "register" && !validatedInvitation ? (
            <form className="form-stack" onSubmit={handleInvitationContinue}>
              <label htmlFor="invitationLink">
                Invitation Link <span className="required">*</span>
                <input
                  id="invitationLink"
                  type="text"
                  value={invitationLink}
                  onChange={(e) => setInvitationLink(e.target.value)}
                  placeholder="Paste the complete invitation URL from Super Admin"
                  autoComplete="off"
                  required
                />
              </label>
              <p className="muted" style={{ margin: 0, fontSize: "0.84rem" }}>
                Registration requires a single-use invitation link generated by the Super Admin.
              </p>
              <button type="submit" disabled={validatingInvite}>
                {validatingInvite ? "Validating Invitation..." : "Continue"}
                <span aria-hidden="true"> -&gt;</span>
              </button>
            </form>
          ) : (
            <form className="form-stack" onSubmit={handleSubmit}>
              {mode === "register" ? (
                <>
                  <div
                    className="alert alert-success"
                    role="status"
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <span>
                      Invitation verified for <strong>{validatedInvitation.maskedEmail || email}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={resetInvitationStep}
                      style={{
                        background: "transparent",
                        border: "none",
                        color: "inherit",
                        textDecoration: "underline",
                        cursor: "pointer",
                        padding: 0,
                        fontSize: "0.82rem",
                        fontWeight: 600,
                      }}
                    >
                      Change Link
                    </button>
                  </div>

                  {/* Field 1: Name */}
                  <label htmlFor="fullName">
                    1. Name <span className="required">*</span>
                    <input
                      id="fullName"
                      type="text"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Enter your full name"
                      autoComplete="name"
                      required
                    />
                  </label>

                  {/* Field 2: Phone */}
                  <label htmlFor="phone">
                    2. Phone Number <span className="muted">(optional)</span>
                    <input
                      id="phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="e.g. 0911..."
                      autoComplete="tel"
                    />
                  </label>

                  {/* Field 3: Google Account Email (Prefilled & Locked from Invitation) */}
                  <label htmlFor="email">
                    3. Google Account Email <span className="required">*</span>
                    <input
                      id="email"
                      type="email"
                      value={email}
                      readOnly
                      disabled
                      autoComplete="email"
                      required
                    />
                  </label>

                  {/* Field 4: Username */}
                  <label htmlFor="username">
                    4. Username <span className="required">*</span>
                    <input
                      id="username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Choose a unique username"
                      autoComplete="username"
                      required
                    />
                  </label>

                  {/* Field 5: Password */}
                  <label htmlFor="password">
                    5. Password <span className="required">*</span>
                    <input
                      id="password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 4 characters"
                      autoComplete="new-password"
                      required
                    />
                  </label>
                </>
              ) : (
                <>
                  {/* Login Field 1: Username */}
                  <label htmlFor="username">
                    Username
                    <input
                      id="username"
                      type="text"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="Enter your username"
                      autoComplete="username"
                      required
                    />
                  </label>

                  {/* Login Field 2: Password */}
                  <label htmlFor="password">
                    Password
                    <input
                      id="password"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Enter your password"
                      autoComplete="current-password"
                      required
                    />
                  </label>
                </>
              )}

              <button type="submit" disabled={loading}>
                {loading
                  ? mode === "login"
                    ? "Signing in..."
                    : "Registering..."
                  : mode === "login"
                  ? "Sign in"
                  : "Register Account"}
                <span aria-hidden="true"> -&gt;</span>
              </button>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

export default Login;
