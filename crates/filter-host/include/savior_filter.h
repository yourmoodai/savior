#ifndef SAVIOR_FILTER_H
#define SAVIOR_FILTER_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct { uint32_t start, end; float score; } savior_span;
enum savior_capability { SAVIOR_SPANS = 1, SAVIOR_MASK_WORD = 2 };
enum savior_status { SAVIOR_OK = 0, SAVIOR_ERROR = 1 };
typedef struct {
    uint32_t version, size, capability;
    int32_t (*create)(void **);
    int32_t (*detect)(void *, const uint8_t *, uint32_t, savior_span *,
                      uint32_t capacity, uint32_t *written);
    void (*destroy)(void *);
} savior_api_v1;
/* Table and code remain valid until unload. The host owns all buffers.
   No exception, retained pointer or asynchronous callback may cross this ABI. */
#ifdef _WIN32
__declspec(dllexport)
#else
__attribute__((visibility("default")))
#endif
const savior_api_v1 *savior_filter_v1(void);
#ifdef __cplusplus
}
#endif
#endif
