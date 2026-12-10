import { useEffect, useState } from "react";
import type { DesktopSettings, SoundValue, ThemePref } from "../../main/settings.ts";
import { app, useApp } from "../lib/app-model.ts";
import { applyAppearance } from "../lib/appearance.ts";
import { bridge } from "../lib/rpc.ts";
import { copyText } from "../lib/clipboard.ts";
import { Accounts, ApiKeys, Environments, VoiceSettings } from "./SettingsAccess.tsx";
import { CodeProviders } from "./CodeProviders.tsx";
import { LocalProfiles } from "./LocalProfiles.tsx";
import { Labs } from "./Labs.tsx";
import { RemoteMachines } from "./Machines.tsx";
import { PhoneAccessPage } from "./PhoneAccess.tsx";
import { DelegationPage } from "./Delegation.tsx";
import { EmailAlerts } from "./Inbox.tsx";
import { ConnectorSettings, CustomModels, MissionSettings, SessionDefaults, SessionManagement, UsagePage, WorktreeSettings } from "./SettingsAgent.tsx";
import { ModelSetup } from "./model-setup/ModelSetup.tsx";
import { NavIcon } from "./NavIcon.tsx";
import { SETTINGS_PAGES, matchesSettings } from "../lib/nav-pages.ts";
import { SUPPORTED_LOCALES, resolveLocale, t, type LocaleCode } from "../lib/i18n.ts";

const AGENT_PAGES: Record<string, () => React.ReactElement | null> = {
  "session-defaults": SessionDefaults, missions: MissionSettings, "custom-models": CustomModels, worktrees: WorktreeSettings,
  machines: RemoteMachines,
  profiles: LocalProfiles,
  labs: Labs,
  "phone-access": PhoneAccessPage,
  delegation: DelegationPage,
  "email-alerts": EmailAlerts,
  connectors: ConnectorSettings, "session-management": SessionManagement, usage: UsagePage,
  "api-keys": ApiKeys, environments: Environments, accounts: Accounts, "code-providers": CodeProviders, voice: VoiceSettings,
  "model-setup": ModelSetup,
};

export function Settings({ page, go }: { page: string; go(r: string): void }) {
  const a = useApp();
  const s = a.settings;
  const locale = resolveLocale(s?.locale);
  const [query, setQuery] = useState("");
  const shown = SETTINGS_PAGES.filter((p) => {
    const label = t(locale, `settings.page.${p.id}`);
    return matchesSettings(p, query) || (query.trim().length > 0 && label.toLowerCase().includes(query.trim().toLowerCase()));
  });
  return (
    <div className="settings">
      <nav className="settings-nav" aria-label={t(locale, "settings.title")}>
        <input type="search" aria-label={t(locale, "settings.findSetting")} placeholder={t(locale, "settings.findSetting")} value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && shown[0]) go(`/settings/${shown[0].id}`); else if (e.key === "Escape") setQuery(""); }} />
        {shown.map((p) => <button key={p.id} className={page === p.id ? "on" : ""} aria-current={page === p.id} onClick={() => go(`/settings/${p.id}`)}><NavIcon d={p.icon} />{t(locale, `settings.page.${p.id}`)}</button>)}
        {!shown.length && <div className="muted small pad" role="status">{t(locale, "settings.noMatches", { query: query.trim() })}</div>}
      </nav>
      <div className="settings-body">
        {!s ? <div className="muted">{t(locale, "common.loading")}</div> : AGENT_PAGES[page] ? (() => { const P = AGENT_PAGES[page]; return <P />; })() : page === "appearance" ? <Appearance s={s} locale={locale} /> : page === "notifications" ? <Notifications s={s} locale={locale} /> : page === "support" ? <Support locale={locale} /> : <General s={s} locale={locale} />}
      </div>
    </div>
  );
}

const Row = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => (
  <div className="row"><div className="row-label"><div>{label}</div>{hint && <div className="muted small">{hint}</div>}</div><div className="row-ctl">{children}</div></div>
);

const SHORTCUTS = [["spec", "Toggle Spec mode (Ctrl+Alt+M)"], ["reasoning", "Cycle reasoning (Ctrl+Alt+R)"], ["autonomy", "Cycle autonomy (Ctrl+L)"], ["files", "Files (Ctrl+P)"], ["terminal", "Terminal (Ctrl+J)"], ["browser", "Browser (Shift+Ctrl+B)"], ["sidechat", "Side chat (Alt+Ctrl+S)"], ["dictation", "Voice dictation (Ctrl+Shift+D)"]] as const;

function General({ s, locale }: { s: DesktopSettings; locale: LocaleCode }) {
  const toggleShortcut = (id: string) => void app.updateSettings({ disabledShortcuts: s.disabledShortcuts.includes(id) ? s.disabledShortcuts.filter((x) => x !== id) : [...s.disabledShortcuts, id] });
  return (
    <>
      <h2>{t(locale, "settings.general.title")}</h2>
      <Row label={t(locale, "settings.general.language")}>
        <select aria-label={t(locale, "settings.general.language")} value={resolveLocale(s.locale)} onChange={(e) => void app.updateSettings({ locale: e.target.value })}>
          {SUPPORTED_LOCALES.map((loc) => (
            <option key={loc.code} value={loc.code}>
              {loc.nativeLabel === loc.label ? loc.label : `${loc.nativeLabel} (${loc.label})`}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t(locale, "settings.general.autoOpenFilePreviews")} hint={t(locale, "settings.general.autoOpenFilePreviewsHint")}><input type="checkbox" checked={s.autoOpenFilePreviews} onChange={(e) => void app.updateSettings({ autoOpenFilePreviews: e.target.checked })} /></Row>
      <Row label={t(locale, "settings.general.keepAwake")} hint={t(locale, "settings.general.keepAwakeHint")}><input type="checkbox" checked={s.keepAwakeEnabled} onChange={(e) => void app.updateSettings({ keepAwakeEnabled: e.target.checked })} /></Row>
      <Row label={t(locale, "settings.general.autoUpdate")}><input type="checkbox" checked={s.desktopAutoUpdateEnabled} onChange={(e) => void app.updateSettings({ desktopAutoUpdateEnabled: e.target.checked })} /></Row>
      <Row label={t(locale, "settings.general.updateFeedUrl")} hint={t(locale, "settings.general.updateFeedUrlHint")}><input type="url" aria-label={t(locale, "settings.general.updateFeedUrl")} placeholder="https://example.com/rigwell" defaultValue={s.updateFeedUrl} onBlur={(e) => { if (e.target.value !== s.updateFeedUrl) void app.updateSettings({ updateFeedUrl: e.target.value.trim() }); }} /></Row>
      <Row label={t(locale, "settings.general.updatePublicKey")} hint={t(locale, "settings.general.updatePublicKeyHint")}><input aria-label={t(locale, "settings.general.updatePublicKey")} placeholder="base64 or -----BEGIN PUBLIC KEY-----" defaultValue={s.updatePublicKey} onBlur={(e) => { if (e.target.value.trim() !== s.updatePublicKey) void app.updateSettings({ updatePublicKey: e.target.value.trim() }); }} /></Row>
      <Row label={t(locale, "settings.general.trayIcon")} hint={t(locale, "settings.general.trayIconHint")}><input type="checkbox" aria-label={t(locale, "settings.general.trayIcon")} checked={s.menuBarEnabled} onChange={(e) => void app.updateSettings({ menuBarEnabled: e.target.checked })} /></Row>
      <h3>{t(locale, "settings.general.shortcuts")}</h3>
      {SHORTCUTS.map(([id, label]) => <Row key={id} label={label}><input type="checkbox" aria-label={label} checked={!s.disabledShortcuts.includes(id)} onChange={() => toggleShortcut(id)} /></Row>)}
    </>
  );
}

function SoundPicker({ label, value, onChange, kind, locale }: { label: string; value: SoundValue; onChange(v: SoundValue): void; kind: "awaiting" | "completion"; locale: LocaleCode }) {
  const sel = typeof value === "object" ? "file" : value;
  return (
    <Row label={label}>
      <select value={sel} aria-label={label} onChange={async (e) => {
        const v = e.target.value;
        if (v === "file") { const p = await bridge().dialog.pickFile([{ name: "Audio", extensions: ["wav", "mp3", "ogg"] }]); if (p) onChange({ file: p }); } else onChange(v as SoundValue);
      }}>
        <option value="off">{t(locale, "settings.notifications.soundOff")}</option><option value="bell">{t(locale, "settings.notifications.soundBell")}</option><option value="ok">{t(locale, "settings.notifications.soundChime")}</option><option value="ack">{t(locale, "settings.notifications.soundBlip")}</option><option value="file">{t(locale, "settings.notifications.soundCustom")}</option>
      </select>
      {typeof value === "object" && <span className="muted small"> {value.file.split("/").pop()}</span>}
      <button onClick={() => void bridge().app.testSound(kind)}>{t(locale, "common.test")}</button>
    </Row>
  );
}

function Notifications({ s, locale }: { s: DesktopSettings; locale: LocaleCode }) {
  const up = (patch: unknown) => void app.updateSettings(patch);
  return (
    <>
      <h2>{t(locale, "settings.notifications.title")}</h2>
      <h3>{t(locale, "settings.notifications.desktopAlerts")}</h3>
      <Row label={t(locale, "settings.notifications.finished")} hint={t(locale, "settings.notifications.finishedHint")}><input type="checkbox" aria-label="Finished alerts" checked={s.notifications.finished} onChange={(e) => up({ notifications: { finished: e.target.checked } })} /></Row>
      <Row label={t(locale, "settings.notifications.needsInput")} hint={t(locale, "settings.notifications.needsInputHint")}><input type="checkbox" aria-label="Needs input alerts" checked={s.notifications.needsInput} onChange={(e) => up({ notifications: { needsInput: e.target.checked } })} /></Row>
      <h3>{t(locale, "settings.notifications.sounds")}</h3>
      <SoundPicker label={t(locale, "settings.notifications.whenFinished")} kind="completion" value={s.sounds.completionSound} onChange={(v) => up({ sounds: { completionSound: v } })} locale={locale} />
      <SoundPicker label={t(locale, "settings.notifications.whenNeedsYou")} kind="awaiting" value={s.sounds.awaitingInputSound} onChange={(v) => up({ sounds: { awaitingInputSound: v } })} locale={locale} />
      <Row label={t(locale, "settings.notifications.volume")}><input type="range" min={0} max={100} value={s.sounds.soundVolume} aria-label={t(locale, "settings.notifications.volume")} onChange={(e) => up({ sounds: { soundVolume: Number(e.target.value) } })} /> <span className="small">{s.sounds.soundVolume}</span></Row>
      <Row label={t(locale, "settings.notifications.playSounds")}><select value={s.sounds.soundFocusMode} aria-label="Sound focus mode" onChange={(e) => up({ sounds: { soundFocusMode: e.target.value } })}><option value="always">{t(locale, "settings.notifications.focusAlways")}</option><option value="focused">{t(locale, "settings.notifications.focusFocused")}</option><option value="unfocused">{t(locale, "settings.notifications.focusUnfocused")}</option></select></Row>
      <Row label={t(locale, "settings.notifications.subagentSounds")} hint={t(locale, "settings.notifications.subagentSoundsHint")}><select value={s.sounds.subagentSounds} aria-label="Subagent sounds" onChange={(e) => up({ sounds: { subagentSounds: e.target.value } })}><option value="off">{t(locale, "settings.notifications.soundOff")}</option><option value="quiet">{t(locale, "settings.notifications.soundQuiet")}</option></select></Row>
    </>
  );
}

function Appearance({ s, locale }: { s: DesktopSettings; locale: LocaleCode }) {
  const ap = s.appearance;
  const [tokens, setTokens] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => setTokens(JSON.stringify(ap.tokens ?? {}, null, 2)), [ap.tokens]);
  // Apply to the page at once (no wait for the round trip), then save.
  const set = (patch: Partial<DesktopSettings["appearance"]>) => { applyAppearance({ ...ap, ...patch }); void app.updateSettings({ appearance: patch }); };
  const copyTokens = async () => { try { await copyText(tokens); setErr(""); } catch (e) { setErr(`Copy failed: ${(e as Error).message}`); } };
  const importTokens = () => { try { const parsed = JSON.parse(tokens); set({ tokens: parsed }); setErr(""); } catch { setErr(t(locale, "settings.appearance.invalidJson")); } };
  return (
    <>
      <h2>{t(locale, "settings.appearance.title")}</h2>
      <div className="theme-cards" role="radiogroup" aria-label={t(locale, "settings.appearance.theme")}>
        {(["system", "light", "dark"] as ThemePref[]).map((theme) => (
          <button key={theme} role="radio" aria-checked={ap.theme === theme} className={"theme-card" + (ap.theme === theme ? " on" : "")} onClick={() => set({ theme })}>
            <span className={"theme-prev " + theme} aria-hidden="true"><i /><i /><i /></span>
            <span>{t(locale, `settings.appearance.theme.${theme}`)}</span>
          </button>
        ))}
      </div>
      <Row label={t(locale, "settings.appearance.accentColor")}><input type="color" value={ap.accent ?? "#4f8cff"} aria-label={t(locale, "settings.appearance.accentColor")} onChange={(e) => set({ accent: e.target.value })} /> <button onClick={() => set({ accent: undefined })}>{t(locale, "common.reset")}</button></Row>
      <Row label={t(locale, "settings.appearance.startupBgDark")} hint={t(locale, "settings.appearance.startupBgDarkHint")}><input type="color" value={ap.startupBackground.dark} aria-label="Dark startup background" onChange={(e) => set({ startupBackground: { ...ap.startupBackground, dark: e.target.value } })} /></Row>
      <Row label={t(locale, "settings.appearance.startupBgLight")}><input type="color" value={ap.startupBackground.light} aria-label="Light startup background" onChange={(e) => set({ startupBackground: { ...ap.startupBackground, light: e.target.value } })} /></Row>
      <Row label={t(locale, "settings.appearance.contrast")}><select value={ap.contrast} aria-label={t(locale, "settings.appearance.contrast")} onChange={(e) => set({ contrast: e.target.value as "normal" | "high" })}><option value="normal">{t(locale, "settings.appearance.contrast.normal")}</option><option value="high">{t(locale, "settings.appearance.contrast.high")}</option></select></Row>
      <Row label={t(locale, "settings.appearance.uiFont")}><input value={ap.uiFont} aria-label={t(locale, "settings.appearance.uiFont")} onChange={(e) => set({ uiFont: e.target.value })} /> <input type="number" min={11} max={20} value={ap.uiFontSize} aria-label="Interface font size" onChange={(e) => set({ uiFontSize: Number(e.target.value) })} /></Row>
      <Row label={t(locale, "settings.appearance.contentFont")}><input value={ap.contentFont} aria-label={t(locale, "settings.appearance.contentFont")} onChange={(e) => set({ contentFont: e.target.value })} /> <input type="number" min={11} max={22} value={ap.contentFontSize} aria-label="Content font size" onChange={(e) => set({ contentFontSize: Number(e.target.value) })} /></Row>
      <Row label={t(locale, "settings.appearance.codeFont")}><input value={ap.codeFont} aria-label={t(locale, "settings.appearance.codeFont")} onChange={(e) => set({ codeFont: e.target.value })} /> <input type="number" min={10} max={20} value={ap.codeFontSize} aria-label="Code font size" onChange={(e) => set({ codeFontSize: Number(e.target.value) })} /></Row>
      <Row label={t(locale, "settings.appearance.diffView")}>
        <select value={ap.diffView.mode} aria-label={t(locale, "settings.appearance.diffView")} onChange={(e) => set({ diffView: { ...ap.diffView, mode: e.target.value as "unified" | "split" } })}><option value="unified">{t(locale, "settings.appearance.diffView.unified")}</option><option value="split">{t(locale, "settings.appearance.diffView.split")}</option></select>
        <label className="check small"><input type="checkbox" checked={ap.diffView.wrap} onChange={(e) => set({ diffView: { ...ap.diffView, wrap: e.target.checked } })} />{t(locale, "settings.appearance.diffView.wrap")}</label>
        <label className="check small"><input type="checkbox" checked={ap.diffView.markers} onChange={(e) => set({ diffView: { ...ap.diffView, markers: e.target.checked } })} />{t(locale, "settings.appearance.diffView.markers")}</label>
      </Row>
      <Row label={t(locale, "settings.appearance.reduceMotion")}><input type="checkbox" aria-label={t(locale, "settings.appearance.reduceMotion")} checked={ap.reduceMotion} onChange={(e) => set({ reduceMotion: e.target.checked })} /></Row>
      <h3>{t(locale, "settings.appearance.themeColors")}</h3>
      <p className="muted small">Named color tokens per theme as JSON, for example {`{"dark": {"surface": "#1e1d1c"}, "light": {}}`}. Copy this to share a theme, or paste one and import it.</p>
      <textarea className="tokens" value={tokens} onChange={(e) => setTokens(e.target.value)} aria-label="Theme tokens" rows={6} />
      <div className="row-ctl"><button onClick={importTokens}>{t(locale, "common.import")}</button><button onClick={() => void copyTokens()}>{t(locale, "common.copy")}</button>{err && <span className="error-text">{err}</span>}</div>
    </>
  );
}

function Support({ locale }: { locale: LocaleCode }) {
  const [info, setInfo] = useState<any>();
  const [err, setErr] = useState("");
  const a = useApp();
  useEffect(() => { void bridge().app.info().then(setInfo); }, [a.daemon.state]);
  const diag = info ? `Rigwell ${info.version}\nElectron ${info.electron}\nChrome ${info.chrome}\nPlatform ${info.platform}\nHome ${info.home}\nBackground service: ${info.daemon.state} (pid ${info.daemon.pid ?? "none"})` : "";
  return (
    <>
      <h2>{t(locale, "settings.support.title")}</h2>
      <pre className="diag" data-testid="diagnostics">{diag}</pre>
      <div className="row-ctl">
        <button onClick={() => void copyText(diag).then(() => setErr(""), (e) => setErr(`Copy failed: ${(e as Error).message}`))}>{t(locale, "settings.support.copyDiagnostics")}</button>
        <button onClick={() => void bridge().daemon.restart()}>{t(locale, "settings.support.restartService")}</button>
        <button onClick={() => info && void bridge().shell.openPath(`${info.home}/logs`)}>{t(locale, "settings.support.openLogs")}</button>
        {err && <span className="error-text" role="alert">{err}</span>}
      </div>
    </>
  );
}
