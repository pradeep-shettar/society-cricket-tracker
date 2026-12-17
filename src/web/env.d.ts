declare module "*.css";

// Google Identity Services (loaded from accounts.google.com/gsi/client).
interface GoogleCredentialResponse {
  credential: string;
}
interface Window {
  google?: {
    accounts: {
      id: {
        initialize(options: {
          client_id: string;
          callback: (response: GoogleCredentialResponse) => void;
          auto_select?: boolean;
          cancel_on_tap_outside?: boolean;
          ux_mode?: "popup" | "redirect";
          use_fedcm_for_prompt?: boolean;
        }): void;
        renderButton(
          parent: HTMLElement,
          options: { theme?: string; size?: string; text?: string; shape?: string; width?: number; logo_alignment?: string },
        ): void;
        disableAutoSelect(): void;
      };
    };
  };
}
