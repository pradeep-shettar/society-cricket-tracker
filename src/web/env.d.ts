declare module "*.css";

// The in-app guides, imported as text and rendered by components/Markdown.
declare module "*.md?raw" {
  const content: string;
  export default content;
}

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
