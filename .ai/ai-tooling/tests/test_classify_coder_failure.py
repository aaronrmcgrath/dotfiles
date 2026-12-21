"""Run: python3 -m pytest ~/.ai/ai-tooling/tests (or: python3 ~/.ai/ai-tooling/tests/test_classify_coder_failure.py)"""
import importlib.machinery
import importlib.util
import pathlib
import sys
import unittest

PI_SESSION = pathlib.Path(__file__).resolve().parent.parent / "pi-session"


def load_pi_session():
    loader = importlib.machinery.SourceFileLoader("pi_session", str(PI_SESSION))
    spec = importlib.util.spec_from_loader("pi_session", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


ps = load_pi_session()


class ClassifyCoderFailure(unittest.TestCase):
    def assertClass(self, msg, expected):
        self.assertEqual(ps.classify_coder_failure(msg), expected, msg)

    def test_existing_families_unchanged(self):
        self.assertClass("no required module provides package x", "missing_module")
        self.assertClass("declared and not used: x", "unused_import_or_var")
        self.assertClass("undefined: helper", "undefined_symbol")
        self.assertClass("cannot use x (variable of type int) as string value", "type_or_sig_mismatch")
        self.assertClass("syntax error: unexpected newline", "syntax_error")
        self.assertClass("request timed out", "timeout_or_http")

    def test_unknown_struct_field_is_undefined_symbol(self):
        self.assertClass(
            "internal/server/server.go:129:3: unknown field pointsTmpl in struct literal of type Server",
            "undefined_symbol",
        )

    def test_redeclaration_is_duplicate_decl(self):
        self.assertClass("vet: ./auth.go:42:7: maxOTCAttempts redeclared in this block", "duplicate_decl")
        self.assertClass(
            "vet: internal/server/rss_audio_test.go:7:18: method Server.handleRSSAudio already declared at x.go:17:18",
            "duplicate_decl",
        )

    def test_value_use_errors_are_type_or_sig_mismatch(self):
        self.assertClass("vet: ./main.go:60:12: registerPages(mux, tmpl, auth) (no value) used as value", "type_or_sig_mismatch")
        self.assertClass('vet: t.go:26:15: strings.Repeat("a", 64) (value of type string) is not constant', "type_or_sig_mismatch")

    def test_stray_declaration_is_syntax_error(self):
        self.assertClass("main_test.go:9:1: expected declaration, found auth", "syntax_error")

    def test_gate_refusal_is_not_a_coder_failure(self):
        self.assertClass("Hybrid gate blocked inserting 48 lines via code_patch_symbol.", "gate_refused")
        self.assertClass("In hybrid mode, use code_write_symbol (local coder) by default.", "gate_refused")

    def test_wrapper_without_real_error_stays_other(self):
        self.assertClass("code_write_symbol error: Local coder failed after 2 attempts (coder14-ext). Last error:", "other")

    def test_wrapper_classifies_the_real_error_after_last_error(self):
        body = (
            "code_write_symbol error: Local coder failed after 2 attempts (coder14-ext). Last error:\n"
            "Verification failed (reverted internal/server/server.go):\n"
            "internal/server/server.go:57:1: syntax error: non-declaration statement outside function body"
        )
        self.assertClass(body, "syntax_error")

    def test_wrapper_with_undefined_field_is_undefined_symbol(self):
        body = (
            "code_write_symbol error: Local coder failed after 2 attempts (coder14-ext). Last error:\n"
            "s.templates undefined (type *Server has no field or method templates)"
        )
        self.assertClass(body, "undefined_symbol")

    def test_wrapper_with_lint_rejection_is_lint_or_security(self):
        body = "code_write_symbol error: Local coder failed after 2 attempts (coder14-ext). Last error:\nFast lint rejected output:\nsecret found"
        self.assertClass(body, "lint_or_security")


if __name__ == "__main__":
    sys.exit(0 if unittest.main(exit=False).result.wasSuccessful() else 1)
