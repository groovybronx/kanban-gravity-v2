import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectHeadless,
  interpretPickerProcess,
  pickWorkspaceDirectory,
  validateWorkspaceDirectory,
  type PickerProcessOutcome,
  type PickerProcessRunner,
} from "../../src/server/runtime/workspacePicker.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("TU-3 Workspace Picker Adapter & Directory Validation", () => {
  describe("detectHeadless", () => {
    it("detects CI environments", () => {
      expect(detectHeadless("darwin", { CI: "true" })).toEqual({
        headless: true,
        reason: "ci_environment",
      });
      expect(detectHeadless("linux", { CI: "1", DISPLAY: ":0" })).toEqual({
        headless: true,
        reason: "ci_environment",
      });
    });

    it("detects SSH remote sessions", () => {
      expect(
        detectHeadless("darwin", { SSH_CONNECTION: "1.2.3.4 22 5.6.7.8 22" }),
      ).toEqual({
        headless: true,
        reason: "ssh_remote_session",
      });
      expect(detectHeadless("linux", { SSH_TTY: "/dev/pts/0" })).toEqual({
        headless: true,
        reason: "ssh_remote_session",
      });
    });

    it("detects Linux without DISPLAY or WAYLAND_DISPLAY", () => {
      expect(detectHeadless("linux", {})).toEqual({
        headless: true,
        reason: "no_display_server",
      });
      expect(detectHeadless("linux", { DISPLAY: ":0" })).toEqual({
        headless: false,
        reason: null,
      });
      expect(detectHeadless("linux", { WAYLAND_DISPLAY: "wayland-0" })).toEqual(
        {
          headless: false,
          reason: null,
        },
      );
    });

    it("allows interactive desktop darwin and win32", () => {
      expect(detectHeadless("darwin", {})).toEqual({
        headless: false,
        reason: null,
      });
      expect(detectHeadless("win32", {})).toEqual({
        headless: false,
        reason: null,
      });
    });
  });

  describe("pickWorkspaceDirectory cross-platform contracts", () => {
    it("returns headless fallback without invoking any process when CI=true", async () => {
      let called = false;
      const runner: PickerProcessRunner = async () => {
        called = true;
        return { status: 0, stdout: "/tmp", stderr: "" };
      };
      const result = await pickWorkspaceDirectory({
        platform: "darwin",
        env: { CI: "true" },
        runner,
      });
      expect(called).toBe(false);
      expect(result).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "ci_environment",
      });
    });

    it("handles darwin osascript success and locale-independent (-128) cancel", async () => {
      const invoked: Array<{ cmd: string; args: ReadonlyArray<string> }> = [];
      const successRunner: PickerProcessRunner = async (cmd, args) => {
        invoked.push({ cmd, args });
        return { status: 0, stdout: "/tmp/my-repo\n", stderr: "" };
      };
      const ok = await pickWorkspaceDirectory({
        platform: "darwin",
        env: {},
        prompt: "Choose Project",
        runner: successRunner,
      });
      expect(invoked[0]?.cmd).toBe("osascript");
      expect(ok).toEqual({
        supported: true,
        cancelled: false,
        fallbackRequired: false,
        path: resolve("/tmp/my-repo"),
        reason: null,
      });

      const frCancelRunner: PickerProcessRunner = async () => ({
        status: 1,
        stdout: "",
        stderr: "execution error: Annulé par l'utilisateur. (-128)",
      });
      const cancelled = await pickWorkspaceDirectory({
        platform: "darwin",
        env: {},
        runner: frCancelRunner,
      });
      expect(cancelled).toEqual({
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      });
    });

    it("handles linux zenity, kdialog ENOENT fallback, cancel, and double-ENOENT fallback", async () => {
      const calls: string[] = [];
      const fallbackToKdialog: PickerProcessRunner = async (cmd) => {
        calls.push(cmd);
        if (cmd === "zenity") {
          const err = Object.assign(new Error("spawn zenity ENOENT"), {
            code: "ENOENT",
          });
          return { status: null, stdout: "", stderr: "", error: err };
        }
        return { status: 0, stdout: "/home/dev/project\n", stderr: "" };
      };
      const kdialogOk = await pickWorkspaceDirectory({
        platform: "linux",
        env: { DISPLAY: ":0" },
        runner: fallbackToKdialog,
      });
      expect(calls).toEqual(["zenity", "kdialog"]);
      expect(kdialogOk).toEqual({
        supported: true,
        cancelled: false,
        fallbackRequired: false,
        path: resolve("/home/dev/project"),
        reason: null,
      });

      const linuxCancel: PickerProcessRunner = async () => ({
        status: 1,
        stdout: "",
        stderr: "",
      });
      expect(
        await pickWorkspaceDirectory({
          platform: "linux",
          env: { WAYLAND_DISPLAY: "wayland-0" },
          runner: linuxCancel,
        }),
      ).toEqual({
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      });

      const linuxDisplayError: PickerProcessRunner = async () => ({
        status: 1,
        stdout: "",
        stderr: "Gtk-WARNING **: cannot open display: :99",
      });
      expect(
        await pickWorkspaceDirectory({
          platform: "linux",
          env: { DISPLAY: ":99" },
          runner: linuxDisplayError,
        }),
      ).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "picker_failed:exit_1",
      });

      const doubleMissing: PickerProcessRunner = async () => {
        const err = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return { status: null, stdout: "", stderr: "", error: err };
      };
      expect(
        await pickWorkspaceDirectory({
          platform: "linux",
          env: { DISPLAY: ":0" },
          runner: doubleMissing,
        }),
      ).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "picker_binary_not_found",
      });
    });

    it("handles win32 PowerShell UTF-8 encoding, Unicode smart-quote escaping, and empty-stdout cancel", async () => {
      const winOk: PickerProcessRunner = async (cmd, args) => {
        expect(cmd).toBe("powershell");
        expect(args).toContain("-STA");
        const script = args[args.length - 1] ?? "";
        expect(script).toContain(
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        );
        expect(script).not.toContain("\u2019");
        expect(script).toContain("Select ''My'' Folder");
        return { status: 0, stdout: "/tmp/win-workspace\r\n", stderr: "" };
      };
      const res = await pickWorkspaceDirectory({
        platform: "win32",
        env: {},
        prompt: "Select \u2018My\u2019 Folder",
        runner: winOk,
      });
      expect(res.supported).toBe(true);
      expect(res.cancelled).toBe(false);
      expect(res.path).toBe(resolve("/tmp/win-workspace"));

      const winCancel: PickerProcessRunner = async () => ({
        status: 0,
        stdout: "",
        stderr: "",
      });
      expect(
        await pickWorkspaceDirectory({
          platform: "win32",
          env: {},
          runner: winCancel,
        }),
      ).toEqual({
        supported: true,
        cancelled: true,
        fallbackRequired: false,
        path: null,
        reason: null,
      });
    });

    it("returns unsupported_platform fallback for unknown OS", async () => {
      const outcome = await pickWorkspaceDirectory({
        platform: "freebsd",
        env: {},
      });
      expect(outcome).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "unsupported_platform",
      });
    });

    it("interprets unexpected non-zero exit as fallbackRequired", () => {
      const proc: PickerProcessOutcome = {
        status: 2,
        stdout: "",
        stderr: "window server unavailable",
      };
      expect(interpretPickerProcess("darwin", proc)).toEqual({
        supported: false,
        cancelled: false,
        fallbackRequired: true,
        path: null,
        reason: "picker_failed:exit_2",
      });
    });
  });

  describe("validateWorkspaceDirectory", () => {
    it("accepts existing directories and rejects empty, missing, or file paths", () => {
      const dir = mkdtempSync(join(tmpdir(), "kanban-tu3-val-"));
      tempDirs.push(dir);
      const filePath = join(dir, "file.txt");
      writeFileSync(filePath, "hello");

      expect(validateWorkspaceDirectory(dir)).toEqual({
        valid: true,
        path: resolve(dir),
        code: null,
      });
      expect(validateWorkspaceDirectory("   ")).toEqual({
        valid: false,
        path: null,
        code: "EMPTY_PATH",
      });
      expect(validateWorkspaceDirectory(filePath)).toEqual({
        valid: false,
        path: resolve(filePath),
        code: "PATH_NOT_DIRECTORY",
      });
      const missing = join(dir, "does-not-exist");
      expect(validateWorkspaceDirectory(missing)).toEqual({
        valid: false,
        path: resolve(missing),
        code: "PATH_NOT_FOUND",
      });
    });
  });
});
