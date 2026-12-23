import { bypassActive } from "./src/auth/prometrix.ts";

/** Runs once when the server starts. */
export function register() {
  if (bypassActive()) {
    console.warn(
      "\n!!! STATUS=development: Prometrix sign-in is OFF. Every request is " +
        "served as the static dev user. Never run a server like this. !!!\n",
    );
  }
}
