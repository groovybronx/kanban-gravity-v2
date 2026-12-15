import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

if (process.env.DEBUG_DOM !== "1") {
  configure({
    getElementError: (message: string | null) => {
      const error = new Error(message ?? "Element not found");
      error.name = "TestingLibraryElementError";
      return error;
    },
  });
}

afterEach(() => {
  cleanup();
});
