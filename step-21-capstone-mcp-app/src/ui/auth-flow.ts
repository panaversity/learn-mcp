import { createAuthClient } from "better-auth/client";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

const authClient = createAuthClient({
  plugins: [oauthProviderClient()],
});

Object.assign(window, {
  stockroomAuth: {
    signIn: (email: string, password: string) => authClient.signIn.email({ email, password }),
    signUp: (name: string, email: string, password: string) =>
      authClient.signUp.email({ name, email, password }),
    consent: (accept: boolean) => authClient.oauth2.consent({ accept }),
    continueAfterSignUp: () => authClient.oauth2.continue({ created: true }),
  },
});
