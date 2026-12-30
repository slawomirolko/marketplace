import type { AnalysisConsent } from "../types.ts";
import { Modal } from "./Modal.tsx";

export interface OpenCodeConsentDialogProps {
  consentPrompt: AnalysisConsent;
  startingAnalysis: boolean;
  onClose: () => void;
  onConfirm: (prompt: AnalysisConsent) => Promise<void>;
}

export const OpenCodeConsentDialog = ({ consentPrompt, startingAnalysis, onClose, onConfirm }: OpenCodeConsentDialogProps) => (
  <Modal title="Analyse the OpenCode requests" onClose={onClose}>
    <p>The analysis sends one captured request through the project setup inside Docker image {consentPrompt.commands.image ?? "the pinned image"}.</p>
    <ul className="consent-commands">
      <li>
        MCP server command: <code>{consentPrompt.commands.mcpServer ?? "none"}</code>
      </li>
      <li>
        Plugin package: <code>{consentPrompt.commands.plugin ?? "none"}</code>
      </li>
    </ul>
    <p>
      Consent fingerprint: <code>{consentPrompt.fingerprint}</code>
    </p>
    <footer className="steps-footer">
      <button type="button" disabled={startingAnalysis} onClick={() => void onConfirm(consentPrompt)}>
        Start analysis
      </button>
    </footer>
  </Modal>
);
