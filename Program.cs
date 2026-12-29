using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System.Text.Json;

// Read source and SDK metadata only. Never load a checkout's project, generators or assemblies.
if ( args is ["--surface", var typeName] )
{
	var texts = JsonSerializer.Deserialize<string[]>( Console.In.ReadToEnd() )!;
	References.Surface( typeName, texts.Select( text => CSharpSyntaxTree.ParseText( text ) ) );
	return;
}
if ( args.Length != 1 && args is not [_, "--refs", _] ) throw new ArgumentException( "Expected the checkout path and optional --refs NAME." );
var root = Path.GetFullPath( args[0] );
var defines = (Environment.GetEnvironmentVariable( "GITNEXUS_ROSLYN_DEFINES" ) ?? "")
	.Split( ';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries );
var options = new CSharpParseOptions( LanguageVersion.Latest, preprocessorSymbols: defines );
var trees = Sources( root ).Order( StringComparer.Ordinal )
	.Select( path => CSharpSyntaxTree.ParseText( File.ReadAllText( path ), options,
		Path.GetRelativePath( root, path ).Replace( '\\', '/' ) ) ).ToArray();
var platform = ((string)AppContext.GetData( "TRUSTED_PLATFORM_ASSEMBLIES" )!).Split( Path.PathSeparator );
var references = platform.Where( path => Path.GetDirectoryName( path ) == Path.GetDirectoryName( typeof(object).Assembly.Location ) )
	.Select( path => MetadataReference.CreateFromFile( path ) );
var compilation = CSharpCompilation.Create( "SourceAnalysis", trees, references,
	new CSharpCompilationOptions( OutputKind.DynamicallyLinkedLibrary ) );

if ( args.Length == 3 )
{
	References.Report( compilation, args[2] );
	return;
}
var methods = new Dictionary<IMethodSymbol, int>( SymbolEqualityComparer.Default );
var declarations = new List<object>();
var calls = new List<int[]>();
foreach ( var tree in trees )
{
	var model = compilation.GetSemanticModel( tree );
	foreach ( var method in tree.GetRoot().DescendantNodes().OfType<MethodDeclarationSyntax>() )
	{
		if ( model.GetDeclaredSymbol( method ) is not { } source ) continue;
		var caller = Index( source );
		if ( caller < 0 ) continue;
		foreach ( var invocation in method.DescendantNodes( node => node is not LocalFunctionStatementSyntax )
			.OfType<InvocationExpressionSyntax>() )
		{
			if ( model.GetSymbolInfo( invocation ).Symbol is not IMethodSymbol target ) continue;
			var callee = Index( target );
			if ( callee < 0 ) continue;
			var span = invocation.GetLocation().GetLineSpan();
			calls.Add( [caller, callee, span.StartLinePosition.Line + 1, span.StartLinePosition.Character,
				span.EndLinePosition.Line + 1, span.EndLinePosition.Character] );
		}
	}
}
Console.WriteLine( JsonSerializer.Serialize( new { declarations, calls } ) );

int Index( IMethodSymbol symbol )
{
	var method = (symbol.ReducedFrom ?? symbol).OriginalDefinition;
	method = method.PartialImplementationPart ?? method;
	if ( method.MethodKind != MethodKind.Ordinary || method.DeclaringSyntaxReferences.Length != 1 ) return -1;
	if ( methods.TryGetValue( method, out var index ) ) return index;
	if ( method.DeclaringSyntaxReferences[0].GetSyntax() is not MethodDeclarationSyntax decl ) return -1;
	var line = decl.Identifier.GetLocation().GetLineSpan().StartLinePosition.Line + 1;
	index = declarations.Count;
	methods.Add( method, index );
	declarations.Add( new { path = decl.SyntaxTree.FilePath, name = decl.Identifier.ValueText, line,
		start = decl.GetLocation().GetLineSpan().StartLinePosition.Line + 1 } );
	return index;
}

static IEnumerable<string> Sources( string directory )
{
	if ( (File.GetAttributes( directory ) & FileAttributes.ReparsePoint) != 0 ) yield break;
	foreach ( var file in Directory.EnumerateFiles( directory, "*.cs" ) )
		if ( (File.GetAttributes( file ) & FileAttributes.ReparsePoint) == 0 ) yield return file;
	foreach ( var child in Directory.EnumerateDirectories( directory ) )
		if ( !Path.GetFileName( child ).StartsWith( '.' ) &&
			Path.GetFileName( child ) is not ("bin" or "obj" or "node_modules" or "packages") )
			foreach ( var file in Sources( child ) ) yield return file;
}
