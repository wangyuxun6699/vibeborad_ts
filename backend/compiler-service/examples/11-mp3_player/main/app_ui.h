#pragma once
#include <stddef.h>
#include <stdio.h>

typedef struct {
    size_t count;
    const char *(*name)(int index);
    FILE *(*open)(int index);
} mp3_playlist_t;

void mp3_player_init(void);
void mp3_player_init_with_playlist(const mp3_playlist_t *source);
void music_ui(void);




