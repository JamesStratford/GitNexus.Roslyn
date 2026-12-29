using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using System.Text.Json;

internal static class References
{
	public static void Report( CSharpCompilation compilation, string name )
	{
		var sites = new List<object>();
		var unresolved = 0;
		foreach ( var tree in compilation.SyntaxTrees )
		{
			if ( !tree.GetText().ToString().Contains( name, StringComparison.Ordinal ) ) continue;
			var model = compilation.GetSemanticModel( tree );
			void Add( SyntaxNode node, string kind, ISymbol symbol )
			{
				if ( symbol is IMethodSymbol method ) symbol = method.ReducedFrom ?? method;
				var target = symbol.OriginalDefinition;
				if ( !target.Locations.Any( l => l.IsInSource ) ) return;
				sites.Add( new { path = tree.FilePath, line = node.GetLocation().GetLineSpan().StartLinePosition.Line + 1,
					kind, signature = target.ToDisplayString(), id = target.GetDocumentationCommentId() } );
			}
			foreach ( var node in tree.GetRoot().DescendantNodes() )
			{
				if ( node is MethodDeclarationSyntax decl && decl.Identifier.ValueText == name &&
					model.GetDeclaredSymbol( decl ) is IMethodSymbol declared )
				{
					Add( decl, "declaration", declared );
					if ( declared.OverriddenMethod is { } parent ) Add( decl, "overrides", parent );
					foreach ( var contract in declared.ContainingType.AllInterfaces )
						foreach ( var member in contract.GetMembers( name ) )
							if ( SymbolEqualityComparer.Default.Equals( declared,
								declared.ContainingType.FindImplementationForInterfaceMember( member ) ) )
								Add( decl, "implements", member );
				}
				if ( node is ObjectCreationExpressionSyntax creation &&
					creation.Type.GetLastToken().ValueText == name )
				{
					if ( model.GetSymbolInfo( creation ).Symbol is IMethodSymbol ctor ) Add( creation, "new", ctor );
					else unresolved++;
				}
				if ( node is not SimpleNameSyntax simple || simple.Identifier.ValueText != name ) continue;
				var symbol = model.GetSymbolInfo( simple ).Symbol;
				if ( symbol is null )
				{
					unresolved++;
					continue;
				}
				SyntaxNode expression = simple.Parent is MemberAccessExpressionSyntax access && access.Name == simple
					? access : simple;
				var kind = expression.Parent switch
				{
					AssignmentExpressionSyntax assignment when assignment.Left == expression && symbol is IEventSymbol
						=> assignment.IsKind( SyntaxKind.AddAssignmentExpression ) ? "subscribe" :
							assignment.IsKind( SyntaxKind.SubtractAssignmentExpression ) ? "unsubscribe" : "write",
					InvocationExpressionSyntax call when call.Expression == expression => "invoke",
					_ => "reference"
				};
				Add( simple, kind, symbol );
			}
		}
		Console.WriteLine( JsonSerializer.Serialize( new { sites, unresolved } ) );
	}

	public static void Surface( string typeName, IEnumerable<SyntaxTree> trees )
	{
		// Compare declared public contracts, including names, defaults, accessors and constraints.
		var signatures = new SortedSet<string>( StringComparer.Ordinal );
		foreach ( var type in trees.SelectMany( t => t.GetRoot().DescendantNodes().OfType<TypeDeclarationSyntax>() ) )
		{
			if ( type.Identifier.ValueText != typeName ) continue;
			foreach ( var member in type.Members.Where( m => m.Modifiers.Any( SyntaxKind.PublicKeyword ) ) )
			{
				var signature = member switch
				{
					MethodDeclarationSyntax m => m.WithBody( null ).WithExpressionBody( null ).WithSemicolonToken( default ),
					PropertyDeclarationSyntax p => p.WithExpressionBody( null ).WithInitializer( null ).WithSemicolonToken( default ),
					_ => member
				};
				signatures.Add( signature.WithoutTrivia().NormalizeWhitespace().ToFullString() );
			}
		}
		Console.WriteLine( JsonSerializer.Serialize( signatures ) );
	}
}
