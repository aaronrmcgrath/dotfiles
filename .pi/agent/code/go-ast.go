package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/parser"
	"go/printer"
	"go/token"
	"html/template"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

type SymbolInfo struct {
	Name          string `json:"name"`
	QualifiedName string `json:"qualifiedName,omitempty"`
	Kind          string `json:"kind"`
	Signature     string `json:"signature"`
	StartLine     int    `json:"startLine"`
	EndLine       int    `json:"endLine"`
}

type FileOutline struct {
	Header  string       `json:"header"`
	Symbols []SymbolInfo `json:"symbols"`
}

func exprString(fset *token.FileSet, e ast.Expr) string {
	var buf bytes.Buffer
	_ = printer.Fprint(&buf, fset, e)
	return buf.String()
}

func funcSignature(fset *token.FileSet, fn *ast.FuncDecl) string {
	stub := &ast.FuncDecl{
		Recv: fn.Recv,
		Name: fn.Name,
		Type: fn.Type,
	}
	var buf bytes.Buffer
	_ = printer.Fprint(&buf, fset, stub)
	return strings.TrimSpace(buf.String())
}

func recvTypeName(fn *ast.FuncDecl) string {
	if fn.Recv == nil || len(fn.Recv.List) == 0 {
		return ""
	}
	t := fn.Recv.List[0].Type
	if star, ok := t.(*ast.StarExpr); ok {
		if id, ok := star.X.(*ast.Ident); ok {
			return "(*" + id.Name + ")"
		}
		return "(" + exprString(token.NewFileSet(), t) + ")"
	}
	if id, ok := t.(*ast.Ident); ok {
		return id.Name
	}
	return ""
}

func outlineFile(path string) error {
	src, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, path, src, parser.ParseComments)
	if err != nil {
		return err
	}

	var headerParts []string
	headerParts = append(headerParts, "package "+file.Name.Name)
	for _, imp := range file.Imports {
		if imp.Name != nil {
			headerParts = append(headerParts, fmt.Sprintf("import %s %s", imp.Name.Name, imp.Path.Value))
		} else {
			headerParts = append(headerParts, "import "+imp.Path.Value)
		}
	}

	var symbols []SymbolInfo
	for _, decl := range file.Decls {
		switch d := decl.(type) {
		case *ast.FuncDecl:
			start := fset.Position(d.Pos()).Line
			if d.Doc != nil {
				if docLine := fset.Position(d.Doc.Pos()).Line; docLine < start {
					start = docLine
				}
			}
			end := fset.Position(d.End()).Line
			kind := "func"
			qual := d.Name.Name
			if recv := recvTypeName(d); recv != "" {
				kind = "method"
				qual = recv + "." + d.Name.Name
			}
			symbols = append(symbols, SymbolInfo{
				Name:          d.Name.Name,
				QualifiedName: qual,
				Kind:          kind,
				Signature:     funcSignature(fset, d),
				StartLine:     start,
				EndLine:       end,
			})
		case *ast.GenDecl:
			if d.Tok == token.TYPE {
				for _, spec := range d.Specs {
					ts, ok := spec.(*ast.TypeSpec)
					if !ok {
						continue
					}
					start := fset.Position(d.Pos()).Line
					if d.Doc != nil {
						if docLine := fset.Position(d.Doc.Pos()).Line; docLine < start {
							start = docLine
						}
					}
					end := fset.Position(ts.End()).Line
					if len(d.Specs) == 1 {
						end = fset.Position(d.End()).Line
					}
					sig := "type " + ts.Name.Name
					switch ts.Type.(type) {
					case *ast.StructType:
						sig += " struct"
					case *ast.InterfaceType:
						sig += " interface"
					}
					symbols = append(symbols, SymbolInfo{
						Name:          ts.Name.Name,
						QualifiedName: ts.Name.Name,
						Kind:          "type",
						Signature:     sig,
						StartLine:     start,
						EndLine:       end,
					})
				}
			} else if d.Tok == token.VAR || d.Tok == token.CONST {
				kind := "var"
				if d.Tok == token.CONST {
					kind = "const"
				}
				for _, spec := range d.Specs {
					vs, ok := spec.(*ast.ValueSpec)
					if !ok || len(vs.Names) == 0 {
						continue
					}
					start := fset.Position(vs.Pos()).Line
					if len(d.Specs) == 1 {
						start = fset.Position(d.Pos()).Line
						if d.Doc != nil {
							if docLine := fset.Position(d.Doc.Pos()).Line; docLine < start {
								start = docLine
							}
						}
					} else if vs.Doc != nil {
						if docLine := fset.Position(vs.Doc.Pos()).Line; docLine < start {
							start = docLine
						}
					}
					end := fset.Position(vs.End()).Line
					if len(d.Specs) == 1 {
						end = fset.Position(d.End()).Line
					}
					name := vs.Names[0].Name
					sig := kind + " " + name
					if vs.Type != nil {
						sig += " " + exprString(fset, vs.Type)
					}
					symbols = append(symbols, SymbolInfo{
						Name:          name,
						QualifiedName: name,
						Kind:          kind,
						Signature:     sig,
						StartLine:     start,
						EndLine:       end,
					})
				}
			}
		}
	}

	out := FileOutline{
		Header:  strings.Join(headerParts, "\n"),
		Symbols: symbols,
	}
	if out.Symbols == nil {
		out.Symbols = []SymbolInfo{}
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}

func checkTemplates(root string) error {
	var errs []string
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			name := d.Name()
			if name == ".git" || name == "vendor" || name == "node_modules" || strings.HasPrefix(name, ".") && p != root {
				return filepath.SkipDir
			}
			if p != root && isModuleCache(p) {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(p))
		if ext != ".html" && ext != ".tmpl" && ext != ".gohtml" {
			return nil
		}
		data, rerr := os.ReadFile(p)
		if rerr != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, rerr))
			return nil
		}
		if _, perr := template.New(filepath.Base(p)).Parse(string(data)); perr != nil {
			errs = append(errs, fmt.Sprintf("%s: %v", p, perr))
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(errs) > 0 {
		for _, e := range errs {
			fmt.Fprintln(os.Stderr, e)
		}
		os.Exit(1)
	}
	return nil
}

// isModuleCache reports whether dir is a Go module cache (GOMODCACHE, e.g. ~/go/pkg/mod).
// Its contents are upstream dependencies, not project templates.
func isModuleCache(dir string) bool {
	return filepath.Base(dir) == "mod" && filepath.Base(filepath.Dir(dir)) == "pkg"
}

// siblingDecls lists package-level types (full source) and func/method signatures from the
// other non-test .go files in the same directory as file. The local coder needs these to
// reference fields, methods and types it cannot see from the target file alone.
func siblingDecls(file string) (string, error) {
	dir := filepath.Dir(file)
	self, _ := filepath.Abs(file)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	fset := token.NewFileSet()
	var typeSrc, sigs []string
	for _, ent := range entries {
		name := ent.Name()
		if ent.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
			continue
		}
		path := filepath.Join(dir, name)
		if abs, _ := filepath.Abs(path); abs == self {
			continue
		}
		src, rerr := os.ReadFile(path)
		if rerr != nil {
			continue
		}
		f, perr := parser.ParseFile(fset, path, src, parser.ParseComments)
		if perr != nil {
			continue
		}
		for _, decl := range f.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				sigs = append(sigs, fmt.Sprintf("%s (%s)", funcSignature(fset, d), name))
			case *ast.GenDecl:
				if d.Tok != token.TYPE {
					continue
				}
				for _, spec := range d.Specs {
					ts, ok := spec.(*ast.TypeSpec)
					if !ok {
						continue
					}
					var buf bytes.Buffer
					_ = printer.Fprint(&buf, fset, &ast.GenDecl{Tok: token.TYPE, Specs: []ast.Spec{ts}})
					typeSrc = append(typeSrc, strings.TrimSpace(buf.String()))
				}
			}
		}
	}
	var out []string
	if len(typeSrc) > 0 {
		out = append(out, "Package types:", strings.Join(typeSrc, "\n\n"))
	}
	if len(sigs) > 0 {
		out = append(out, "Package functions and methods:", strings.Join(sigs, "\n"))
	}
	return strings.Join(out, "\n\n"), nil
}

func main() {
	checkTmplDir := flag.String("check-templates", "", "validate all .html/.tmpl/.gohtml templates under dir")
	siblingsFile := flag.String("siblings", "", "print package types and signatures from sibling files of this .go file")
	flag.Parse()

	if *siblingsFile != "" {
		out, err := siblingDecls(*siblingsFile)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		fmt.Print(out)
		return
	}

	if *checkTmplDir != "" {
		if err := checkTemplates(*checkTmplDir); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}

	if flag.NArg() != 1 {
		fmt.Fprintln(os.Stderr, "usage: go-ast <file.go> | go-ast -check-templates <dir>")
		os.Exit(2)
	}
	if err := outlineFile(flag.Arg(0)); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
