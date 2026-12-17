/**
 * Registers every job handler. Import this module once for its side effects in each process
 * entry point (server, worker, Vercel function) and in the test setup.
 */
import '../modules/pipeline/jobs'; // pr.analyse, validation.*, preview.check, risk.assess, graph.sync
import '../modules/ai/jobs'; // ai.explain
import '../modules/github/jobs'; // github.publish
import '../modules/automations/jobs'; // outbound.deliver
