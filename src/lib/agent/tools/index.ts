/**
 * Tool-Based AI System - Exports
 * 
 * MCP-Style Tool-Based Architektur für KI-gesteuerte Board-Operationen.
 * Ersetzt das alte Phase 1/Phase 2 System.
 */

// Tool Definitions (OpenAI Function Calling Format)
export {
    toolDefinitions,
    getToolDefinitions,
    getToolByName,
    type ToolDefinition
} from './toolDefinitions';

// System Prompt Builder
export {
    buildToolSystemPrompt,
    aiBoardContext,
    buildMinimalSystemPrompt,
    type SelectedCardContext
} from './toolSystemPrompt';

// Tool Executor
export {
    executeToolCall,
    executeToolCalls,
    summarizeResults,
    type ToolCall,
    type ToolResult,
    type ExecutionContext
} from './toolExecutor';

// OER Tools (Open Educational Resources)
export {
    // API Client
    searchOer,
    getOerDetails,
    listOerSources,
    checkApiHealth,
    getApiBaseUrl,
    type OerSearchParams,
    type OerSearchResult,
    type OerSource,
    
    // Tool Functions
    executeSearchOer,
    executeAddCardsFromOer,
    executeListOerSources,
    executeSearchOerForCard,
    
    // Tool Args Types
    type SearchOerArgs,
    type AddCardsFromOerArgs,
    type ListOerSourcesArgs,
    type SearchOerForCardArgs,
    
    // Cache Management
    getLastSearchResults,
    clearSearchCache
} from './oer/index';
