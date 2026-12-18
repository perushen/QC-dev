import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { LoginPage } from "../src/pages/Login";
import { SessionProvider, useSession } from "../src/store/session";
import { me, mockApi, networkDown } from "./helpers";

function Gate() {
  const { status } = useSession();
  return status === "anonymous" ? <LoginPage /> : <p data-testid="status">{status}</p>;
}

async function openLogin(routes: Parameters<typeof mockApi>[0] = {}) {
  const server = mockApi({ "GET /session": { body: { authenticated: false } }, ...routes });
  render(<MemoryRouter><SessionProvider><Gate /></SessionProvider></MemoryRouter>);
  const email = (await screen.findByLabelText("Work email")) as HTMLInputElement;
  const password = screen.getByLabelText("Password") as HTMLInputElement;
  return { server, email, password, user: userEvent.setup(), submit: screen.getByRole("button", { name: "Sign in" }) as HTMLButtonElement };
}

describe("the sign-in page", () => {
  it("is set up for a password manager and a keyboard", async () => {
    const { email, password } = await openLogin();
    expect(document.title).toBe("Sign in · Relationship Copilot");
    expect(email.type).toBe("email");
    expect(email.autocomplete).toBe("username");
    expect(password.type).toBe("password");
    expect(password.autocomplete).toBe("current-password");
    expect(document.activeElement).toBe(email);
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeTruthy();
  });

  it("can show the password while typing, and hides it by default", async () => {
    const { password, user } = await openLogin();
    const toggle = screen.getByRole("button", { name: /^Show\s*password$/ });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle);
    expect(password.type).toBe("text");
    expect(screen.getByRole("button", { name: /^Hide\s*password$/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("asks for what is missing without contacting the server", async () => {
    const { server, user, submit, email, password } = await openLogin();
    await user.click(submit);
    expect(screen.getByText("Enter your work email.")).toBeTruthy();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(server.of("POST", "/login")).toHaveLength(0);

    await user.type(email, "demo.user@examplefirm.test");
    await user.click(submit);
    expect(screen.queryByText("Enter your work email.")).toBeNull();
    expect(screen.getByText("Enter your password.")).toBeTruthy();
    expect(server.of("POST", "/login")).toHaveLength(0);
  });

  it("signs in with the trimmed email and the password exactly as typed", async () => {
    let signedIn = false;
    const { server, user, email, password } = await openLogin({
      "POST /login": () => {
        signedIn = true;
        return { body: { ok: true } };
      },
      "GET /me": () => (signedIn ? { body: me() } : { status: 401 }),
    });
    await user.type(email, "  demo.user@examplefirm.test ");
    await user.type(password, " correct horse battery {Enter}"); // Enter submits; spaces in a password are kept
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("authenticated"));
    expect(server.of("POST", "/login").map((c) => c.body)).toEqual([
      { username: "demo.user@examplefirm.test", password: " correct horse battery " },
    ]);
  });

  it("says the same thing for a wrong password and an unknown email, and clears the password", async () => {
    const { user, email, password } = await openLogin({
      "POST /login": { status: 401, body: { error: "invalid credentials" } },
    });
    await user.type(email, "nobody@examplefirm.test");
    await user.type(password, "not the password{Enter}");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("That email and password don't match. Check them and try again.");
    expect(password.value).toBe("");
    expect(email.value).toBe("nobody@examplefirm.test");
    await waitFor(() => expect(document.activeElement).toBe(alert)); // announced, and the next Tab reaches the form
  });

  it("passes on the server's explanation when sign-in is locked", async () => {
    const { user, email, password } = await openLogin({
      "POST /login": { status: 429, body: { error: "Too many failed attempts. Try again in 5 minutes." } },
    });
    await user.type(email, "demo.user@examplefirm.test");
    await user.type(password, "guess{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Too many failed attempts. Try again in 5 minutes.");
  });

  it("explains a lost connection differently from a wrong password", async () => {
    const { user, email, password } = await openLogin({ "POST /login": networkDown() });
    await user.type(email, "demo.user@examplefirm.test");
    await user.type(password, "correct horse battery{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Can't reach the server. Check your connection and try again.");
  });

  it("does not blame the user when the server fails", async () => {
    const { user, email, password } = await openLogin({ "POST /login": { status: 500 } });
    await user.type(email, "demo.user@examplefirm.test");
    await user.type(password, "correct horse battery{Enter}");
    expect((await screen.findByRole("alert")).textContent).toBe("Sign-in is unavailable right now. Try again in a moment.");
  });

  it("tells visitors what the product will not do", async () => {
    await openLogin();
    expect(screen.getByText(/Nothing leaves without your review and explicit approval\./)).toBeTruthy();
    expect(screen.getByText(/Access follows CRM ownership, and every action is recorded\./)).toBeTruthy();
  });
});
