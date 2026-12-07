const linuxCondition = /^( *)if (?:\[\[ "\$OSTYPE" == "linux-gnu"\* \]\]|\[ "\$([A-Za-z_]\w*)" = "Linux" \]); then$/;
const installCondition = /^( +)if \[ "\$INSTALL_GO" = true \]; then$/;
const downloadCommand = /^( *)(?:if ! )?wget "(https:\/\/go\.dev\/dl\/[^"]+)"(?:; then)?$/;
const assignment = /^([A-Za-z_]\w*)="([\w.${}-]+)"$/;
const variable = /\$\{([A-Za-z_]\w*)\}/g;

// Inspect the Go-install branch as data. Any unrecognized statement before the
// download leaves the result unresolved. Taskfile shell commands never run here.
export function inspectGoArchive(script) {
  const lines = script.split(/\r?\n/);
  const downloads = lines.map((line, index) => ({ match: downloadCommand.exec(line), index }))
    .filter(({ match }) => match);
  if (!downloads.length) return null;
  const unresolved = { status: "inconclusive", expectedArchitecture: "arm64" };
  if (downloads.length !== 1) return unresolved;
  const [{ match, index: download }] = downloads;
  const unresolvedDownload = { ...unresolved, scriptLine: download + 1, url: match[2] };
  const install = lines.findIndex((line) => installCondition.test(line));
  const guard = install >= 0 && installCondition.exec(lines[install]);
  if (!guard || install >= download || match[1].length <= guard[1].length) return unresolvedDownload;
  const linux = lines.findLastIndex((line, index) => index < install && linuxCondition.test(line));
  if (linux < 0) return unresolvedDownload;
  const [, linuxIndent, osVariable] = linuxCondition.exec(lines[linux]);
  if (guard[1].length <= linuxIndent.length || lines.slice(linux + 1, install).some((line) =>
    /^(?:else|elif|fi)\b/.test(line.slice(linuxIndent.length)))) return unresolvedDownload;
  if (osVariable && lines.slice(0, linux).filter((line) => line.trim().startsWith(osVariable + "="))
    .map((line) => line.trim()).join("\n") !== osVariable + '="$(uname -s)"') return unresolvedDownload;
  // Resolve the version only when a single literal assignment precedes the
  // install guard. Architecture can still be known if the version is dynamic.
  const versions = lines.slice(linux + 1, install).map((line) => /^ *GO_VERSION=(.*)$/.exec(line)).filter(Boolean);
  const values = new Map();
  const version = versions.length === 1 && /^"([\d.]+)"$/.exec(versions[0][1]);
  if (version) values.set("GO_VERSION", version[1]);
  const expand = (value) => value.replace(variable, (token, name) => values.get(name) ?? token);

  for (let index = install + 1; index < download; index++) {
    const raw = lines[index];
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (!raw.startsWith(match[1]) || raw[match[1].length] === " ") return unresolvedDownload;
    if (/^echo "[^"`]*"$/.test(line) && !line.includes("$(")) continue;
    const binding = assignment.exec(line);
    if (binding) {
      values.set(binding[1], expand(binding[2]));
      continue;
    }
    if (line !== 'case "$(uname -m)" in') return unresolvedDownload;
    let chosen;
    let foundEnd = false;
    for (index++; index < download; index++) {
      const arm = lines[index].trim();
      if (arm === "esac") {
        foundEnd = true;
        break;
      }
      const matchArm = /^([\w|]+)\)\s*(.*?)\s*;;$/.exec(arm);
      if (/^\*\).*\bexit 1\s*;;$/.test(arm) && chosen) continue;
      const armBinding = matchArm && assignment.exec(matchArm[2]);
      if (!armBinding) return unresolvedDownload;
      if (!chosen && matchArm[1].split("|").includes("aarch64")) chosen = armBinding;
    }
    if (!foundEnd || !chosen) return unresolvedDownload;
    values.set(chosen[1], expand(chosen[2]));
  }

  const url = expand(match[2]);
  const archive = url.slice("https://go.dev/dl/".length);
  const architecture = /^go(?:[\d.]+|\$\{GO_VERSION\})\.linux-([\w]+)\.tar\.gz$/.exec(archive)?.[1];
  if (!architecture) return unresolvedDownload;
  return {
    status: architecture === "arm64" ? "covered" : "violation",
    expectedArchitecture: "arm64", architecture, archive, url, scriptLine: download + 1,
  };
}
