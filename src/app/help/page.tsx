import type { Metadata } from 'next';
import Link from 'next/link';
import toolConfig from '@/tool/tool.config';

export const metadata: Metadata = {
  title: `Help — ${toolConfig.name}`,
  description: `How to use ${toolConfig.name}, a single-purpose web tool by itsjust.`,
};

export default function HelpPage() {
  return (
    <div className="help-page">
      <div className="help-card">
        <h1>
          {toolConfig.theme.icon} {toolConfig.name}
        </h1>
        <p className="help-lead">{toolConfig.description}</p>

        <section>
          <h2>Getting started</h2>
          <p>
            {toolConfig.name} does one thing and does it well. Everything runs locally in your
            browser — nothing you enter is uploaded anywhere.
          </p>
        </section>

        <section>
          <h2>Common actions</h2>
          <ul>
            <li>
              <strong>Auto-save</strong> — your work is saved locally in this browser as you go.
            </li>
            <li>
              <strong>Undo / Redo</strong> — use <kbd>Ctrl+Z</kbd> and <kbd>Ctrl+Y</kbd> (or{' '}
              <kbd>Cmd+Z</kbd> / <kbd>Cmd+Shift+Z</kbd> on macOS).
            </li>
            <li>
              <strong>Export</strong> — use the toolbar to export your work as JSON or an image
              (PNG, JPEG, WebP, PDF) without leaving the page.
            </li>
            <li>
              <strong>Dark mode</strong> — toggle the theme in the toolbar; your preference is
              remembered.
            </li>
          </ul>
        </section>

        <section>
          <h2>Privacy</h2>
          <p>
            This is a client-side tool. Your data stays in your browser&apos;s local storage; the
            server only serves the app itself.
          </p>
        </section>

        <Link href="/" className="help-back">
          ← Back to {toolConfig.name}
        </Link>
      </div>
    </div>
  );
}
