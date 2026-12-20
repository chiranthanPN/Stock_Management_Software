import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { emptyWorkspace, loadWorkspace } from './loadWorkspace';

export function useWorkspaceData() {
    const [data, setData] = useState(emptyWorkspace);
    const [loading, setLoading] = useState(true);
    const [connectionError, setConnectionError] = useState(null);
    const [horizon, setHorizon] = useState(30);
    const selectedHorizon = useRef(horizon);
    const refreshId = useRef(0);
    const forecastId = useRef(0);

    const refresh = useCallback(async () => {
        const id = ++refreshId.current;
        const forecast = ++forecastId.current;
        setConnectionError(null);
        try {
            const snapshot = await loadWorkspace(selectedHorizon.current);
            if (id !== refreshId.current) return;
            // A newer horizon only supersedes the forecast portion of this refresh.
            const keepForecast = forecast !== forecastId.current;
            setData(previous => keepForecast ? { ...snapshot, forecasts: previous.forecasts } : snapshot);
        } catch (error) {
            if (id === refreshId.current) {
                setConnectionError(error.message || 'Unable to reach StockPilot API.');
            }
        } finally {
            if (id === refreshId.current) setLoading(false);
        }
    }, []);

    useEffect(() => {
        refresh();
        return () => {
            refreshId.current++;
            forecastId.current++;
        };
    }, [refresh]);

    async function changeHorizon(days) {
        const id = ++forecastId.current;
        selectedHorizon.current = days;
        setHorizon(days);
        setData(previous => ({ ...previous, forecasts: [] }));
        try {
            const { forecasts } = await api.getForecasts(days);
            if (id === forecastId.current) setData(previous => ({ ...previous, forecasts }));
        } catch (error) {
            if (id === forecastId.current) setConnectionError(error.message || 'Failed to load forecasts');
        }
    }

    return { data, loading, connectionError, setConnectionError, refresh, horizon, changeHorizon };
}
