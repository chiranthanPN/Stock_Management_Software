import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { loadWorkspace } from './loadWorkspace';
import { useWorkspaceData } from './useWorkspaceData';

vi.mock('./loadWorkspace', () => ({ emptyWorkspace: {}, loadWorkspace: vi.fn() }));
vi.mock('../api/client', () => ({ api: { getForecasts: vi.fn() } }));

async function start() {
    const { result } = renderHook(useWorkspaceData);
    await waitFor(() => expect(result.current.loading).toBe(false));
    return result;
}

describe('workspace requests', () => {
    beforeEach(() => {
        vi.resetAllMocks();
        loadWorkspace.mockResolvedValue({ inventory: ['first'], forecasts: [30] });
    });

    it('keeps the most recent refresh when an older one fails late', async () => {
        const result = await start();
        const slow = Promise.withResolvers();
        loadWorkspace.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ inventory: ['new'] });
        await act(async () => {
            const pending = result.current.refresh();
            await result.current.refresh();
            slow.reject(new Error('old failure'));
            await pending;
        });
        expect(result.current.data.inventory).toEqual(['new']);
        expect(result.current.connectionError).toBeNull();
    });

    it('preserves a newer forecast while applying the rest of a refresh', async () => {
        const result = await start();
        const slow = Promise.withResolvers();
        loadWorkspace.mockReturnValueOnce(slow.promise);
        api.getForecasts.mockResolvedValue({ forecasts: [7] });
        await act(async () => {
            const pending = result.current.refresh();
            await result.current.changeHorizon(7);
            slow.resolve({ inventory: ['updated'], forecasts: [30] });
            await pending;
        });
        expect(result.current.data).toEqual({ inventory: ['updated'], forecasts: [7] });
        expect(result.current.horizon).toBe(7);
    });

    it('ignores an earlier horizon and retries with the current selection', async () => {
        const result = await start();
        const slow = Promise.withResolvers();
        api.getForecasts.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ forecasts: [14] });
        await act(async () => {
            const pending = result.current.changeHorizon(7);
            await result.current.changeHorizon(14);
            slow.resolve({ forecasts: [7] });
            await pending;
        });
        expect(result.current.data.forecasts).toEqual([14]);
        loadWorkspace.mockRejectedValueOnce(new Error('offline'));
        await act(() => result.current.refresh());
        expect(loadWorkspace).toHaveBeenLastCalledWith(14);
        expect(result.current.data.forecasts).toEqual([14]);
        expect(result.current.connectionError).toBe('offline');
    });
});
