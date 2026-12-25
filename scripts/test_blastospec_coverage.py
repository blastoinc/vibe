"""Tests for blastospec_coverage.py. Run: python3 scripts/test_blastospec_coverage.py"""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
import blastospec_coverage as coverage

REPO = Path(__file__).resolve().parent.parent
SCRIPT = REPO / "scripts" / "blastospec_coverage.py"


def found(source):
    return {(method + " " + path).strip() for method, path in coverage.blasto_routes(source)}


class BlastoRoutes(unittest.TestCase):
    def test_absolute_routes(self):
        cases = {
            '@GET("/reports")': "GET /reports",
            '@post("/api/reports")': "POST /api/reports",
            'if (action === "PUT /api/reports") {}': "PUT /api/reports",
            'if (action === "GET /device") {}': "GET /device",
            'if (path == "/api/reports") {}': "/api/reports",
            'if (path === "/reports") {}': "/reports",
            'if (url.pathname === "/reports") {}': "/reports",
            'return `/icons/${name}.svg` === path;': "/icons/${name}.svg",
            'const paths = ["/api/reports"];': "/api/reports",
        }
        for source, route in cases.items():
            with self.subTest(source):
                self.assertIn(route, found(source))

    def test_match_arms(self):
        source = 'match (path) { "/api/a" => one(), "/b" | "/c" => two(), _ => none() }'
        self.assertEqual(found(source), {"/api/a", "/b", "/c"})

    def test_prefixes(self):
        source = '''
            if (path.startsWith("/api/v1/files/")) {}
            if (action.startsWith("POST /api/totp/")) {}
            const file = action.stripPrefix("GET packages/");
            if (value.startsWith("https://") || value.startsWith("bearer ")) {}
        '''
        self.assertEqual(found(source), {"/api/v1/files/*", "POST /api/totp/*", "GET packages/*"})

    def test_relative_tables(self):
        self.assertEqual(found('if (key === "POST audit/:id/undo") {}'), {"POST audit/:id/undo"})
        self.assertEqual(found('if (rest === "invites/redeem" || rest === "") {}'), {"invites/redeem"})
        self.assertEqual(found('const row = record(rest.stripPrefix("billing/"), "products deals", "none");'), {"products", "deals"})
        self.assertEqual(found('const part = record(rest, "tenants", "extend status");'), {"tenants", "{}/extend", "{}/status"})

    def test_comments_and_assertions_are_not_routes(self):
        source = '''
            /// Answers "GET /api/comment".
            /* path === "/api/block" */
            const link = "https://example.test"; if (path === "/api/real") {}
test(command("route.resolve", ["GET", "/api/absent; still a string"]) ===
    "missing /api/absent");
test(route("GET /api/absent") === "missing");
if (path === "/api/after") {}
        '''
        self.assertEqual(found(source), {"/api/real", "/api/after"})

    def test_method_lists_are_not_routes(self):
        self.assertEqual(found('if (!choice(m, "/method", "GET POST")) {}'), set())

    def test_prefix_lists(self):
        source = '''
    const prefixes = ["/api/help/", "/api/trust"];
    return prefixes.some(prefix => path.startsWith(prefix));
    const root = "/api/" + area;
        '''
        self.assertEqual(found(source), {"/api/help/*", "/api/trust*", "/api/*"})

    def test_route_rows(self):
        source = '["GET;state;project;;", "POST;jobs/*/pause,resume;project;;jobs", `PUT;projects/*;;${fields};projects`]'
        self.assertEqual(found(source), {"GET state", "POST jobs/{}/pause", "POST jobs/{}/resume", "PUT projects/{}"})

    def test_mounted_tables(self):
        cases = {("blasto/sso.blasto", "login"): "/api/auth/sso/login", ("blasto/bridge.blasto", "project"): "/api/vibe/projects/{}",
                 ("blasto/bridge.blasto", "context"): "/api/vibe/projects/{}/context", ("blasto/vcs.blasto", "pulls/id/merge"): "/api/vcs/pulls/{}/merge",
                 ("blasto/system_context.blasto", "/learn"): "/api/context/system/learn", ("blasto/vcs.blasto", "/api/vcs/*"): "/api/vcs/*",
                 ("blasto/other.blasto", "login"): "login"}
        for (file, path), full in cases.items():
            with self.subTest(file + " " + path):
                self.assertEqual(coverage.mounted(file, path), full)

    def test_code_routes_skips_commented_out_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            file = Path(directory) / "blasto" / "routes.blasto"
            file.parent.mkdir()
            file.write_text('''
// path === "/api/retired"
// if (action === "GET /api/retired-action") {}
/* url.pathname === "/api/retired-block"
   "POST /api/retired-arm" => old(), */
if (path === "/api/live") {} // path === "/api/retired-tail"
''', encoding="utf-8")
            self.assertEqual(coverage.code_routes(Path(directory)), {"/api/live": str(Path("blasto/routes.blasto"))})

    def test_repository_route_tables_are_scanned(self):
        routes = coverage.code_routes(REPO)
        for route in ["GET /api/auth/me", "/api/license/status", "/api/trust*", "GET /api/auth/sso/login", "PATCH /api/vibe/projects/{}",
                      "POST /api/context/system/learn", "POST /api/vcs/pulls/{}/merge", "POST /api/coding/jobs/{}/resume"]:
            with self.subTest(route):
                self.assertTrue(routes.get(route, "").endswith(".blasto"))


class Enforcement(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.write("CLAUDE.md", "Read spec/service.blastospec.")
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        self.write(coverage.SETTINGS_FILE, (REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.spec("/api/listed")

    def write(self, name, text):
        file = self.root / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8")

    def spec(self, *paths):
        self.write("spec/service.blastospec", json.dumps({"endpoints": [{"method": "GET", "path": p} for p in paths]}))

    def check(self, **variables):
        env = {k: v for k, v in os.environ.items() if not k.startswith("BLASTOSPEC_") and k != "GITHUB_ACTIONS"}
        done = subprocess.run([sys.executable, str(SCRIPT), "--root", str(self.root)], env={**env, **variables}, capture_output=True, text=True)
        return done.returncode, done.stdout

    def test_repository_requires_coverage_and_spec(self):
        level = json.loads((REPO / coverage.SETTINGS_FILE).read_text(encoding="utf-8"))
        self.assertEqual((level["coverage_check"], level["require_spec"]), ("required", "required"))

    def test_listed_route_passes(self):
        self.write("blasto/routes.blasto", 'if (action === "GET /api/listed") {}')
        # The workflow passes unset repository variables as empty strings.
        self.assertEqual(self.check(BLASTOSPEC_COVERAGE_CHECK="", BLASTOSPEC_REQUIRE_SPEC="")[0], 0)

    def test_unlisted_routes_fail(self):
        for source in ['if (action === "GET /api/extra") {}', 'if (action === "GET /extra") {}', 'if (path.startsWith("/api/extra/")) {}',
                       'const part = record(rest, "extra", "none");']:
            with self.subTest(source):
                self.write("blasto/routes.blasto", source)
                code, output = self.check()
                self.assertEqual(code, 1, output)
                self.assertIn("extra", output)
                self.assertIn("(blasto/routes.blasto) is not listed", output)

    def test_unlisted_command_fails(self):
        self.write("blasto/help.blasto", "const help = `\n  blasto extra\n`;")
        code, output = self.check()
        self.assertEqual(code, 1, output)
        self.assertIn("CLI command 'blasto extra'", output)

    def test_relative_route_needs_an_entry_under_a_mount(self):
        self.write("blasto/routes.blasto", 'if (path.startsWith("/api/admin/trust/")) {}')
        self.write("blasto/trust.blasto", 'if (key === "GET usage") {}')
        # The same path on a consumed service is not an entry for this one.
        self.spec("/api/admin/trust/audit", "/api/trust/usage")
        self.assertEqual(self.check()[0], 1)
        self.spec("/api/admin/trust/usage")
        self.assertEqual(self.check()[0], 0)

    def test_mounted_route_needs_its_own_entry(self):
        # /api/auth/login is another route, so it does not cover the login of the SSO table.
        self.write("blasto/gateway.blasto", 'if (path.startsWith("/api/auth/")) {}')
        self.write("blasto/sso.blasto", 'match (request) { "GET login" => "login", _ => "" }')
        self.spec("/api/auth/login")
        self.assertEqual(self.check()[0], 1)
        self.spec("/api/auth/sso/login")
        self.assertEqual(self.check()[0], 0)

    def test_missing_spec_or_pointer_fails(self):
        self.write("AGENTS.md", "No pointer.")
        self.assertEqual(self.check()[0], 1)
        self.write("AGENTS.md", "Read spec/service.blastospec.")
        (self.root / "spec/service.blastospec").unlink()
        self.assertEqual(self.check()[0], 1)


if __name__ == "__main__":
    unittest.main()
