/* Node-API batch bridge to the system liblz4. No game code or assets. */
#include <node_api.h>
#include <stdint.h>
#include <string.h>

extern int LZ4_compress_default(const char *, char *, int, int);
extern int LZ4_decompress_safe(const char *, char *, int, int);

#define WORD_BYTES 131072
#define COMPRESSED_CAPACITY (WORD_BYTES + WORD_BYTES / 255 + 16)
#define MAX_BATCH 64
#define CHECK(call) do { if ((call) != napi_ok) return failure(env, "Node-API operation failed"); } while (0)

static napi_value failure(napi_env env, const char *message) {
  napi_throw_error(env, NULL, message);
  return NULL;
}

/* Checks the same raw sequence invariants as the portable decoder. */
static int extension(const unsigned char *data, size_t size, size_t *at, size_t *length) {
  if (*length != 15) return 1;
  unsigned int part;
  do {
    if (*at >= size) return 0;
    part = data[(*at)++];
    *length += part;
    if (*length > WORD_BYTES) return 0;
  } while (part == 255);
  return 1;
}

static int valid_block(const unsigned char *data, size_t size) {
  size_t at = 0, produced = 0;
  while (at < size) {
    unsigned int token = data[at++];
    size_t literal = token >> 4;
    if (!extension(data, size, &at, &literal) || literal > size - at || literal > WORD_BYTES - produced) return 0;
    at += literal;
    produced += literal;
    if (at == size) return produced == WORD_BYTES;
    if (size - at < 2 || produced == WORD_BYTES) return 0;
    unsigned int distance = data[at] | ((unsigned int)data[at + 1] << 8);
    at += 2;
    if (!distance || distance > produced) return 0;
    size_t match = token & 15;
    if (!extension(data, size, &at, &match) || match + 4 > WORD_BYTES - produced) return 0;
    produced += match + 4;
  }
  return 0;
}

static napi_value batch(napi_env env, napi_callback_info info) {
  napi_value args[1], result;
  size_t argc = 1;
  void *encode;
  uint32_t count;
  CHECK(napi_get_cb_info(env, info, &argc, args, NULL, &encode));
  if (argc != 1 || napi_get_array_length(env, args[0], &count) != napi_ok || count > MAX_BATCH)
    return failure(env, "Expected a batch of at most 64 buffers");
  CHECK(napi_create_array_with_length(env, count, &result));
  for (uint32_t i = 0; i < count; ++i) {
    napi_value value, output;
    void *input, *destination;
    size_t size;
    CHECK(napi_get_element(env, args[0], i, &value));
    CHECK(napi_get_buffer_info(env, value, &input, &size));
    if (encode) {
      if (size != WORD_BYTES) return failure(env, "LZ4 encoding requires 131072 bytes");
      char compressed[COMPRESSED_CAPACITY];
      int length = LZ4_compress_default(input, compressed, (int)size, sizeof compressed);
      if (length <= 0) return failure(env, "LZ4 compression failed");
      CHECK(napi_create_buffer_copy(env, (size_t)length, compressed, NULL, &output));
    } else {
      if (size == 0 || size > COMPRESSED_CAPACITY) return failure(env, "Invalid LZ4 input size");
      if (!valid_block(input, size)) return failure(env, "Invalid LZ4 block structure");
      CHECK(napi_create_buffer(env, WORD_BYTES, &destination, &output));
      if (LZ4_decompress_safe(input, destination, (int)size, WORD_BYTES) != WORD_BYTES)
        return failure(env, "Invalid LZ4 block or decoded size");
    }
    CHECK(napi_set_element(env, result, i, output));
  }
  return result;
}

NAPI_MODULE_INIT() {
  napi_value encode, decode;
  static int encoding;
  CHECK(napi_create_function(env, "encode", NAPI_AUTO_LENGTH, batch, &encoding, &encode));
  CHECK(napi_create_function(env, "decode", NAPI_AUTO_LENGTH, batch, NULL, &decode));
  CHECK(napi_set_named_property(env, exports, "encode", encode));
  CHECK(napi_set_named_property(env, exports, "decode", decode));
  return exports;
}
