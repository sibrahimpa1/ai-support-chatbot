"""Compares short texts by meaning, and groups the ones that ask the same thing."""

from __future__ import annotations

from collections import OrderedDict
from typing import TYPE_CHECKING, Sequence

import numpy as np

from app.knowledge_base import tokenize

if TYPE_CHECKING:
    from app.embeddings import Embedder

CACHE_SIZE = 5000


class Similarity:
    """Unit vectors with a cache. Falls back to hashed words when the model cannot load."""

    def __init__(self, embedder: "Embedder | None"):
        self.embedder = embedder
        # Same question (`same`), and answered by an article (`covered`). Word overlap is a
        # much rougher measure, so it has its own cut-offs.
        self.same, self.covered = (0.72, 0.70) if embedder else (0.45, 0.35)
        self._cache: OrderedDict[str, np.ndarray] = OrderedDict()

    def _words(self, text: str) -> np.ndarray:
        vector = np.zeros(1024, dtype=np.float32)
        for term in tokenize(text):
            vector[sum(ord(ch) * 31 ** i for i, ch in enumerate(term[:12])) % 1024] += 1
        norm = np.linalg.norm(vector)
        return vector / norm if norm else vector

    def vectors(self, texts: Sequence[str]) -> np.ndarray:
        missing = [t for t in dict.fromkeys(texts) if t not in self._cache]
        if missing:
            fresh = self.embedder.embed(missing) if self.embedder else [self._words(t) for t in missing]
            known = dict(zip(missing, fresh))
        else:
            known = {}
        rows = [known[t] if t in known else self._cache[t] for t in texts]
        self._cache.update(known)
        while len(self._cache) > CACHE_SIZE:
            self._cache.popitem(last=False)
        return np.array(rows, dtype=np.float32)

    def vector(self, text: str) -> np.ndarray:
        return self.vectors([text])[0]


def centroid(vectors: np.ndarray) -> np.ndarray:
    mean = vectors.mean(axis=0)
    return mean / (np.linalg.norm(mean) or 1)


def cluster(vectors: np.ndarray, threshold: float) -> list[list[int]]:
    """Average-link clustering: groups whose members are, on average, at least this similar."""
    if len(vectors) < 2:
        return [[i] for i in range(len(vectors))]
    from sklearn.cluster import AgglomerativeClustering

    distance = np.clip(1 - vectors @ vectors.T, 0, 2)
    labels = AgglomerativeClustering(n_clusters=None, distance_threshold=1 - threshold,
                                     metric="precomputed", linkage="average").fit_predict(distance)
    groups: dict[int, list[int]] = {}
    for i, label in enumerate(labels):
        groups.setdefault(int(label), []).append(i)
    return sorted(groups.values(), key=len, reverse=True)
