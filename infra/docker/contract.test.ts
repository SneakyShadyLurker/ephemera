import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import {
  checkConfig,
  checkContainer,
  composeConfigSchema,
  containerInspectSchema,
  imageInspectSchema,
  probeSchema,
  type Rule,
} from "./contract.ts";

/** Recorded from Docker, then made synthetic: environment values, paths, ids, times and the port. */
const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const json = (name: string) => JSON.parse(fixture(name));

const EXPECTED = {
  dataDir: "/tmp/ephemera-fixture/data",
  imageId: `sha256:${"0123456789abcdef".repeat(4)}`,
};

describe("config mode", () => {
  const user = imageInspectSchema.parse(json("image-inspect.json"))[0]?.Config.User;
  /** The rules the recorded configuration breaks once its service carries `change`. */
  const broken = (change: object, imageUser = user) => {
    const config = json("compose-config.json");
    Object.assign(config.services.ephemera, change);
    return checkConfig(composeConfigSchema.parse(config), imageUser, EXPECTED.dataDir);
  };
  const [data, workflows] = json("compose-config.json").services.ephemera.volumes;
  const ca = { ...workflows, target: "/run/comfyui-ca.pem" };

  test("the example configuration passes, with and without its optional read-only binds", () => {
    for (const volumes of [[data], [data, workflows], [data, workflows, ca]]) {
      expect(broken({ volumes })).toEqual([]);
    }
  });

  test.each<[Rule, object]>([
    ["read-only-root", { read_only: false }],
    ["tmp-tmpfs", { tmpfs: ["/tmp:size=64m,mode=1777,nosuid,nodev"] }],
    ["non-root-user", { user: "0" }],
    ["memory-no-swap", { memswap_limit: 2 * 1024 ** 3 }],
    ["logging-none", { logging: { driver: "local" } }],
    ["loopback-ports", { ports: [{ host_ip: "0.0.0.0", target: 8790 }] }],
    ["loopback-ports", { network_mode: "host" }],
    ["mounts", { volumes: [data, { type: "volume", target: "/app/apps/web/dist" }] }],
    ["mounts", { volumes: [data, { ...workflows, read_only: false }] }],
    ["mounts", { volumes: [{ ...data, bind: { create_host_path: true } }] }],
    ["data-source", { volumes: [{ ...data, source: "/tmp/ephemera-fixture/other" }] }],
    ["image", { image: "ephemera:candidate" }],
    ["cap-drop-all", { cap_add: ["NET_ADMIN"] }],
    ["not-privileged", { privileged: true }],
    ["no-new-privileges", { security_opt: [] }],
    ["namespaces", { pid: "host" }],
    ["devices", { devices: [{ source: "/dev/fuse" }] }],
    ["volumes-from", { volumes_from: ["other"] }],
    ["pids-limit", { pids_limit: -1 }],
  ])("%s breaks with %j", (rule, change) => {
    expect(broken(change)).toEqual([rule]);
  });

  test("a root image, a second service and a missing one are refused", () => {
    expect(broken({}, "0:0")).toEqual(["non-root-user"]);
    const { services } = json("compose-config.json");
    const check = (value: object) =>
      checkConfig(composeConfigSchema.parse({ services: value }), user, EXPECTED.dataDir);
    expect(check({ ...services, sidecar: { image: "nginx" } })).toEqual(["only-service"]);
    expect(check({})).toEqual(["service"]);
  });
});

describe("container mode", () => {
  const probe = probeSchema.parse(json("probe.json"));
  const diff = fixture("container-diff.txt");
  /** The rules the recorded container breaks once `change` is laid over its inspect data. */
  const broken = (
    change: { HostConfig?: object; [key: string]: unknown },
    changes = diff,
    probed: typeof probe | undefined = probe,
  ) => {
    const [recorded] = json("container-inspect.json");
    const HostConfig = { ...recorded.HostConfig, ...change.HostConfig };
    const [container] = containerInspectSchema.parse([{ ...recorded, ...change, HostConfig }]);
    if (!container) throw new Error("fixture holds no container");
    return checkContainer(container, changes, probed, EXPECTED);
  };
  const [data, workflows] = json("container-inspect.json")[0].Mounts;

  test("the recorded running container passes", () => {
    expect(broken({})).toEqual([]);
  });

  test.each<[Rule, Parameters<typeof broken>[0]]>([
    ["read-only-root", { HostConfig: { ReadonlyRootfs: false } }],
    ["tmp-tmpfs", { HostConfig: { Tmpfs: { "/tmp": "size=64m,mode=1777,noexec,nosuid" } } }],
    ["non-root-user", { Config: { User: "" } }],
    ["memory-no-swap", { HostConfig: { MemorySwap: -1 } }],
    ["logging-none", { HostConfig: { LogConfig: { Type: "json-file" } } }],
    ["loopback-ports", { HostConfig: { PublishAllPorts: true } }],
    ["mounts", { Mounts: [data, { ...workflows, RW: true }] }],
    ["data-source", { Mounts: [{ ...data, Source: "/tmp/ephemera-fixture/other" }] }],
    ["image", { Image: `sha256:${"0".repeat(64)}` }],
    ["cap-drop-all", { HostConfig: { CapDrop: null } }],
    ["not-privileged", { HostConfig: { Privileged: true } }],
    ["no-new-privileges", { HostConfig: { SecurityOpt: null } }],
    ["namespaces", { HostConfig: { IpcMode: "host" } }],
    ["devices", { HostConfig: { Devices: [{ PathOnHost: "/dev/fuse" }] } }],
    ["volumes-from", { HostConfig: { VolumesFrom: ["other"] } }],
    ["pids-limit", { HostConfig: { PidsLimit: 0 } }],
    ["healthy", { State: { Running: true, Health: { Status: "unhealthy" } } }],
  ])("%s breaks with %j", (rule, change) => {
    expect(broken(change)).toEqual([rule]);
  });

  test("a written file, a writable root and a probe that could not run are refused", () => {
    expect(broken({}, "C /app\nA /app/notes.txt\n")).toEqual(["empty-diff"]);
    expect(broken({}, diff, { root: "written", app: "EROFS" })).toEqual(["probe-root"]);
    const [recorded] = containerInspectSchema.parse(json("container-inspect.json"));
    expect(recorded && checkContainer(recorded, diff, undefined, EXPECTED)).toEqual([
      "probe-root",
      "probe-app",
    ]);
  });
});

describe("command line", () => {
  const scratch = mkdtempSync(join(tmpdir(), "ephemera-contract-"));
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));
  const secret = `secret-${crypto.randomUUID()}`;

  /** Runs the contract against a stub `docker` that answers `compose config` with `compose`. */
  function run(name: string, compose: string) {
    const bin = join(scratch, name);
    mkdirSync(bin);
    writeFileSync(join(bin, "image.json"), fixture("image-inspect.json"));
    const script = `#!/bin/sh\ncase "$1" in compose) ${compose} ;; image) cat "${bin}/image.json" ;; esac\n`;
    writeFileSync(join(bin, "docker"), script, { mode: 0o755 });
    const result = Bun.spawnSync(["bun", join(import.meta.dirname, "contract.ts"), "config"], {
      env: { PATH: `${bin}:${process.env.PATH}`, EPHEMERA_EXPECTED_DATA_DIR: EXPECTED.dataDir },
      timeout: 10_000,
    });
    return { exitCode: result.exitCode, output: `${result.stdout}${result.stderr}` };
  }

  test("passes, fails by rule name, and never prints an environment value", () => {
    const config = (name: string) => {
      const value = json(name);
      value.services.ephemera.environment = { EPHEMERA_PROXY_KEY: secret };
      const file = join(scratch, name);
      writeFileSync(file, JSON.stringify(value));
      return `cat "${file}"`;
    };
    const passed = run("pass", config("compose-config.json"));
    expect(passed).toMatchObject({ exitCode: 0, output: expect.stringContaining("passed") });
    const failed = run("fail", config("compose-config-no-override.json"));
    expect(failed).toMatchObject({
      exitCode: 1,
      output: expect.stringContaining("memory-no-swap"),
    });
    const refused = run("refused", `echo 'unterminated quoted value "${secret}' >&2; exit 15`);
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain("docker compose failed with exit status 15");
    for (const { output } of [passed, failed, refused]) expect(output).not.toContain(secret);
  });
});
