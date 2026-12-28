import * as budgets from "../../tests/f19-budgets";
import { registerRefreshPerformanceTest } from "./project-refresh-performance.test.helper";

registerRefreshPerformanceTest("forced-custom-stale", budgets);
